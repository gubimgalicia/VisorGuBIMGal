import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { Header } from './ui/components/Header';
import { ModelsPanel } from './ui/components/ModelsPanel';
import { SpatialTreePanel } from './ui/components/SpatialTreePanel';
import { PropertiesPanel } from './ui/components/PropertiesPanel';
import { SectionDxfPanel } from './ui/components/SectionDxfPanel';
import { GisMapPanel } from './ui/components/GisMapPanel';
import { DisplayBar } from './ui/components/DisplayBar';
import { SectionBar } from './ui/components/SectionBar';
import { SearchPanel } from './ui/components/SearchPanel';
import { ComparePanel } from './ui/components/ComparePanel';
import { ClashPanel } from './ui/components/ClashPanel';
import { IdsPanel } from './ui/components/IdsPanel';
import { BcfPanel } from './ui/components/BcfPanel';
import { MeasureBar } from './ui/components/MeasureBar';
import { SavedViewsBar } from './ui/components/SavedViewsBar';
import { ColorByBar } from './ui/components/ColorByBar';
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
  collectAvailablePropertyNames,
  type ColorByMode,
  type ColorSchemeResult,
  type ColorableElement
} from './ui/viewer/colorByProperty';
import { parseModelUrlParam } from './ui/viewer/urlModel';
import type { ModelFileSource } from './ui/viewer/modelRetry';
import {
  buildMedicionesCsv,
  extractSpatialElements,
  resolveElementQuantities,
  type CsvGroupBy,
  type ElementQuantityRow
} from './ui/viewer/csvExport';
import { applySavedView, captureSavedView, type SavedView } from './ui/viewer/savedViews';
import { MeasureOverlay } from './ui/components/MeasureOverlay';
import { Minimap } from './ui/components/Minimap';
import { walkStart, walkStoreys } from './ui/viewer/storeyWalk';
import { MeasureController } from './ui/viewer/MeasureController';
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
  displayStore,
  modelsStore,
  sectionStore,
  selectionStore,
  useStore,
  viewsStore,
  workspaceStore
} from './ui/stores';

import type {
  ElementRef,
  ModelBounds,
  ModelId,
  ModelRecord,
  SelectedElementDetails
} from './domain/models/ModelRecord';
import type { KernelDiagnostic, SpatialTree } from './domain/kernel/KernelPort';
import { filePort, kernel, renderer } from './infrastructure/composition';
import { leafletService } from './infrastructure/gis/LeafletService';

import {
  Layers,
  FolderTree,
  Sliders,
  Scissors,
  Search,
  GitCompareArrows,
  AlertTriangle,
  ShieldCheck,
  MessageSquareWarning
} from 'lucide-react';
import { formatLength, formatNumber, t } from './ui/i18n';

export default function App() {
  const { models, spatialTrees } = useStore(modelsStore);
  const { selectedRef, selectedElement } = useStore(selectionStore);
  const {
    displayRule,
    colorByMode,
    colorByPropName,
    colorLegend,
    availableColorProps,
    compareColorScheme,
    colorOverrideMode
  } = useStore(displayStore);
  const { section, isPickingFace, heightPick, pickedHeight } = useStore(sectionStore);
  const { savedViews, nextIndex: nextSavedViewIndex } = useStore(viewsStore);
  const {
    leftTab,
    rightTab,
    isGisExpanded,
    showMinimap,
    walkStorey,
    statusText,
    isWorking,
    activeBackend
  } = useStore(workspaceStore);
  const [isExportingCsv, setIsExportingCsv] = useState<boolean>(false);
  const [isExportingGlb, setIsExportingGlb] = useState<boolean>(false);
  const [glbProgress, setGlbProgress] = useState<{ completed: number; total: number } | null>(null);
  const glbAbortControllerRef = useRef<AbortController | null>(null);
  const snapshotWaitersRef = useRef<Array<() => void>>([]);

  // Every model follows the display rule, including one loaded after the rule was set
  useEffect(() => {
    for (const model of models) {
      const { others, entries } = modelDisplay(displayRule, model.id, spatialTrees[model.id]);
      renderer.setElementDisplay(model.id, others, entries);
    }
  }, [displayRule, models, spatialTrees]);

  const ifcClasses = useMemo(() => classCounts(Object.values(spatialTrees)), [spatialTrees]);

  const measure = useMemo(() => new MeasureController(renderer, kernel), []);

  // After-frame signal for the minimap: the renderer's handlers stay the viewer's.
  const minimapFrames = useMemo(() => {
    const listeners = new Set<() => void>();
    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      notify: () => {
        for (const listener of listeners) listener();
      }
    };
  }, []);

  // C24: the storeys a user can walk. Picking one stands the eye on it, held at that height, and
  // shows its cut in the minimap; `null` lets the camera move freely again.
  const storeys = useMemo(() => walkStoreys(models.map((model) => spatialTrees[model.id])), [models, spatialTrees]);
  const handleWalkStorey = useCallback(
    (index: number | null) => {
      const storey = index === null ? undefined : storeys[index];
      if (!storey) {
        renderer.walkAt(null);
        workspaceStore.setWalkStorey(null);
        return;
      }
      renderer.walkAt(walkStart(renderer.getCameraPose(), sceneBounds(models), storey.level));
      workspaceStore.setWalkStorey(storey);
    },
    [storeys, models]
  );
  // The menu shows the walked storey by its place in the list, which opening a model can change.
  const walkIndex = useMemo(() => {
    if (!walkStorey) return null;
    const index = storeys.findIndex((storey) => storey.name === walkStorey.name && storey.level === walkStorey.level);
    return index >= 0 ? index : null;
  }, [storeys, walkStorey]);
  // Its model removed, the walked storey is gone from the list: let the camera move freely.
  useEffect(() => {
    if (walkStorey && walkIndex === null) handleWalkStorey(null);
  }, [walkStorey, walkIndex, handleWalkStorey]);

  const bounds = useMemo(() => sceneBounds(models), [models]);
  useEffect(() => {
    const planes = sectionPlanes(section, bounds);
    renderer.setSectionPlanes(planes);
    measure.setPlanes(planes);
  }, [section, bounds, measure]);

  useEffect(() => {
    return measure.subscribe(() => {
      if (measure.getState().kind !== null) {
        sectionStore.setPickingFace(false);
      }
    });
  }, [measure]);

  const handleTogglePickFace = useCallback(
    (active?: boolean) => {
      const next = active ?? !isPickingFace;
      if (next) {
        measure.setKind(null);
        renderer.setPointerMode('measure');
        sectionStore.setPickingFace(true);
        workspaceStore.setStatusText(t('app.statusPickFace'));
      } else {
        sectionStore.setPickingFace(false);
        renderer.setPointerMode(measure.getState().kind ? 'measure' : 'select');
      }
    },
    [isPickingFace, measure]
  );

  const handlePickHeight = useCallback(
    (target: 'top' | 'bottom' | null) => {
      sectionStore.setHeightPick(target);
      if (target) {
        measure.setKind(null);
        renderer.setPointerMode('measure');
        workspaceStore.setStatusText(
          target === 'top'
            ? t('app.statusPickHeightTop')
            : t('app.statusPickHeightBottom')
        );
      } else {
        renderer.setPointerMode(measure.getState().kind ? 'measure' : 'select');
      }
    },
    [measure]
  );

  const handleCanvasPoint = useCallback(
    async (x: number, y: number): Promise<void> => {
      if (!isPickingFace && !heightPick) {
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
        // One pick pass for every probe (A15).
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
      const activePlanes = sectionPlanes(section, bounds);
      const hit = pickFace(mesh, ray, activePlanes) ?? pickFace(mesh, ray, []);
      if (!hit) {
        workspaceStore.setStatusText(t('app.statusFaceDetermineFailed'));
        return;
      }
      if (heightPick) {
        sectionStore.recordPickedHeight(heightPick, hit.point[2]);
        renderer.setPointerMode(measure.getState().kind ? 'measure' : 'select');
        const value = formatLength(hit.point[2], 2);
        workspaceStore.setStatusText(
          heightPick === 'top'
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
      renderer.setPointerMode(measure.getState().kind ? 'measure' : 'select');
      workspaceStore.setStatusText(t('app.statusFaceCutFixed'));
    },
    [isPickingFace, heightPick, measure, section, bounds]
  );

  // With no model left there is nothing to measure on
  useEffect(() => {
    if (models.length === 0) {
      sectionStore.clearPickModes();
      measure.setKind(null);
      measure.clear();
      viewsStore.clearAll();
      displayStore.resetForEmptyScene();
      glbAbortControllerRef.current?.abort();
      glbAbortControllerRef.current = null;
    }
  }, [models.length, measure]);

  useEffect(() => {
    let cancelled = false;
    if (compareColorScheme && models.length > 0) {
      displayStore.setColorLegend(compareColorScheme.legend);
      displayStore.setActiveColorsByModel(compareColorScheme.colorsByModel);
      for (const m of models) {
        renderer.setElementColors(m.id, compareColorScheme.colorsByModel.get(m.id) ?? new Map());
      }
      return;
    }
    if (colorByMode === 'none' || models.length === 0) {
      displayStore.setColorLegend([]);
      const nextColors = new Map<ModelId, Map<number, number>>();
      const bcfColors = displayStore.getBcfColorsByModel();
      for (const m of models) {
        const bcfMap = bcfColors.get(m.id) ?? new Map<number, number>();
        if (bcfMap.size > 0) nextColors.set(m.id, bcfMap);
        renderer.setElementColors(m.id, bcfMap);
      }
      displayStore.setActiveColorsByModel(nextColors);
      return;
    }
    displayStore.clearBcfColors();
    void (async () => {
      const readyModels = models.filter((m) => m.status === 'ready');
      const elements: ColorableElement[] = readyModels.flatMap((m) =>
        extractSpatialElements(m.id, m.fileName, spatialTrees[m.id])
      );
      if (colorByMode === 'material' || colorByMode === 'property') {
        for (const el of elements) {
          if (cancelled) return;
          el.details = await kernel.getElementDetails({ modelId: el.modelId, expressId: el.expressId });
        }
        if (!cancelled) {
          displayStore.setAvailableColorProps(collectAvailablePropertyNames(elements));
        }
      }
      if (cancelled) return;
      const scheme = buildColorScheme(elements, colorByMode, colorByPropName);
      displayStore.setColorLegend(scheme.legend);
      displayStore.setActiveColorsByModel(scheme.colorsByModel);
      for (const m of models) {
        renderer.setElementColors(m.id, scheme.colorsByModel.get(m.id) ?? new Map());
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [compareColorScheme, colorByMode, colorByPropName, models, spatialTrees]);

  const handleChangeColorByMode = useCallback((nextMode: ColorByMode) => {
    displayStore.changeColorByMode(nextMode);
  }, []);

  const handleApplyCompareColors = useCallback(
    (scheme: ColorSchemeResult, kind: 'compare' | 'clash' = 'compare') => {
      displayStore.applyColorOverride(scheme, kind);
    },
    []
  );

  const handleClearCompareColors = useCallback(() => {
    displayStore.clearColorOverride();
  }, []);

  const handleIsolate = useCallback((target: DisplayTarget) => {
    displayStore.isolate(target);
  }, []);

  const handleHide = useCallback((target: DisplayTarget) => {
    displayStore.hide(target);
  }, []);

  // Subscribe to renderer backend changes
  useEffect(() => {
    const stop = renderer.onBackendChange((backend) => workspaceStore.setActiveBackend(backend));
    return () => void stop();
  }, []);

  // Subscribe to model Worker crashes and expose kernel for E2E crash recovery tests
  useEffect(() => {
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__gubim_kernel__ = kernel;
    }
    const stop = kernel.onModelCrash?.((modelId, error) => {
      modelsStore.markCrashed(modelId, error.message);
      workspaceStore.setStatusText(error.message);
    });
    return () => void stop?.();
  }, []);

  const [pendingBcfTopic, setPendingBcfTopic] = useState<{ seq: number; topic: BcfTopic } | null>(null);
  const bcfSeqRef = useRef(0);

  // Load IFC file handler (local File, static fetch, or retry of an existing modelId)
  const loadIfcFile = useCallback(
    async (
      fileInput: ModelFileSource,
      existingModelId?: ModelId
    ): Promise<{ model: ModelRecord; tree: SpatialTree | null } | null> => {
      const modelId: ModelId =
        existingModelId ?? `model-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      modelsStore.setSource(modelId, fileInput);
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

        const buffer = await fileInput.arrayBuffer();

        // 1. Open model in kernel
        const summary = await kernel.openModel(modelId, buffer, (phase, pct) => {
          workspaceStore.setStatusText(t('app.statusPhaseProgress', { phase, pct }));
        });
        opened = true;

        // 2. Stream geometry from kernel to renderer
        workspaceStore.setStatusText(
          t('app.statusProcessingGeometry', {
            backend: activeBackend === 'webgl2' ? 'WebGL2' : 'WebGPU'
          })
        );
        renderer.addModel(modelId);

        let meshCount = 0;
        let bounds: ModelBounds | undefined;
        let streamDiagnostics: KernelDiagnostic[] = [];
        let completed = false;
        const batchMetaMap = new Map<number, ElementBatchMeta>();

        for await (const event of kernel.streamGeometry(modelId)) {
          if (event.type === 'batch') {
            extractBatchElementMeta(event.batch.meshTable, batchMetaMap, event.batch.instanceTable);
            renderer.addBatch(event.batch);
          } else if (event.type === 'progress') {
            workspaceStore.setStatusText(t('app.statusLoadedMeshesProgress', { count: event.processedElements }));
          } else if (event.type === 'complete') {
            completed = true;
            meshCount = event.meshCount;
            bounds = event.bounds;
            streamDiagnostics = event.diagnostics;
          }
        }

        if (!completed) {
          renderer.removeModel(modelId);
          return null;
        }

        modelsStore.setBatchMeta(modelId, batchMetaMap);
        renderer.finishModel(modelId, bounds);

        // 3. Load spatial tree for the model
        const tree = await kernel.getSpatialTree(modelId);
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
          visible: true,
          units,
          elementCount: summary.elementCount,
          meshCount,
          coordinateReference: summary.coordinateReference,
          bounds,
          diagnostics: [...summary.diagnostics, ...streamDiagnostics],
          errorMessage: undefined
        };

        modelsStore.upsertModel(newModel);
        workspaceStore.setStatusText(t('app.statusModelLoaded', { fileName: fileInput.name, count: meshCount }));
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
        const message = err instanceof Error ? err.message : t('common.error');
        console.error('Error loading IFC:', err);
        modelsStore.recordLoadFailure(modelId, fileInput, message);
        workspaceStore.setStatusText(t('app.statusLoadError', { fileName: fileInput.name, message }));
        return null;
      } finally {
        workspaceStore.setIsWorking(false);
      }
    },
    [activeBackend]
  );

  const loadIfcFiles = useCallback(
    async (files: readonly ModelFileSource[]) => {
      for (const file of files) {
        await loadIfcFile(file);
      }
      if (files.length > 1) {
        renderer.fitToView();
      }
    },
    [loadIfcFile]
  );

  const handleRetryModel = useCallback(
    (modelId: ModelId) => {
      const source = modelsStore.getSource(modelId);
      if (!source) return;
      void loadIfcFile(source, modelId);
    },
    [loadIfcFile]
  );

  // Sample model loader
  const handleLoadSample = useCallback(
    async (sampleUrl: string, sampleName: string) => {
      try {
        workspaceStore.setIsWorking(true);
        workspaceStore.setStatusText(t('app.statusDownloadingSample', { sampleName }));
        const resp = await fetch(sampleUrl);
        if (!resp.ok) throw new Error(t('app.httpStatusError', { status: resp.status }));
        const blob = await resp.blob();
        const file = new File([blob], sampleName.split(' ')[0] + '.ifc', { type: 'application/octet-stream' });
        await loadIfcFile(file);
      } catch (err) {
        console.error(err);
        workspaceStore.setStatusText(
          t('app.statusDownloadSampleError', {
            message: err instanceof Error ? err.message : t('common.error')
          })
        );
        workspaceStore.setIsWorking(false);
      }
    },
    [loadIfcFile]
  );

  // Load public model from ?model= or ?ifc= URL parameter once renderer is ready
  const urlModelLoadedRef = useRef(false);
  useEffect(() => {
    if (!activeBackend || urlModelLoadedRef.current || typeof window === 'undefined') return;
    const target = parseModelUrlParam(window.location.search, window.location.href);
    if (!target) return;
    urlModelLoadedRef.current = true;
    void (async () => {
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
    })();
  }, [activeBackend, loadIfcFile]);

  // Subscribe to OS external file opens (e.g. Windows .ifc double-click / single instance) via FilePort
  const externalFilesConsumedRef = useRef(false);
  useEffect(() => {
    if (!activeBackend) return;
    const stop = filePort.onExternalOpen((source) => {
      void loadIfcFile(source);
    });
    if (!externalFilesConsumedRef.current) {
      externalFilesConsumedRef.current = true;
      void filePort.consumeInitialFiles().then(async (initial) => {
        for (const source of initial) {
          await loadIfcFile(source);
        }
      });
    }
    return () => stop();
  }, [activeBackend, loadIfcFile]);

  // Selection handler keyed by ElementRef
  const handleSelectElement = useCallback(
    async (ref: ElementRef | null, keepRightTab = false) => {
      selectionStore.setSelectedRef(ref);
      renderer.setSelection(ref);

      if (!ref) {
        return;
      }

      const model = models.find((m) => m.id === ref.modelId) || models[0];
      if (!model) return;

      const resolvedRef: ElementRef = { modelId: model.id, expressId: ref.expressId, globalId: ref.globalId };
      const details = await kernel.getElementDetails(resolvedRef);
      if (details?.globalId) {
        selectionStore.cacheGuid({ modelId: model.id, expressId: ref.expressId }, details.globalId);
      }

      selectionStore.setSelectedElement(details ? { ...details, modelName: model.fileName } : null);
      if (!keepRightTab) {
        workspaceStore.setRightTab('props');
      }
    },
    [models]
  );

  // Model visibility toggle
  const handleToggleVisibility = useCallback((id: ModelId) => {
    const next = modelsStore.toggleModelVisibility(id);
    if (next !== null) {
      renderer.setModelVisibility(id, next);
    }
  }, []);

  // Remove model
  const handleRemoveModel = useCallback((id: ModelId) => {
    renderer.removeModel(id);
    void kernel.closeModel(id);
    modelsStore.removeModel(id);
    if (selectionStore.forgetModel(id)) {
      renderer.setSelection(null);
    }
    displayStore.forgetModel(id);
    viewsStore.forgetModel(id);
    measure.forgetModel(id);
  }, [measure]);

  const handleSaveView = useCallback(
    (name: string) => {
      const camera = renderer.getCameraPose();
      if (!camera) return;
      const view = captureSavedView({
        id: `view-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        index: nextSavedViewIndex,
        camera,
        models,
        displayRule,
        section,
        selectedRef
      });
      viewsStore.addView(view);
    },
    [nextSavedViewIndex, models, displayRule, section, selectedRef]
  );

  const handleApplySavedView = useCallback(
    (view: SavedView) => {
      const applied = applySavedView(view, models);
      renderer.setCameraPose(applied.camera);
      for (const model of models) {
        const nextVisible = applied.modelVisibilities.get(model.id) ?? model.visible;
        if (nextVisible !== model.visible) {
          renderer.setModelVisibility(model.id, nextVisible);
        }
      }
      modelsStore.applyVisibilities(applied.modelVisibilities);
      displayStore.setDisplayRule(applied.displayRule);
      sectionStore.setSection(applied.section);
      void handleSelectElement(applied.selectedRef);
    },
    [models, handleSelectElement]
  );

  const handleDeleteSavedView = useCallback((id: string) => {
    viewsStore.deleteView(id);
  }, []);

  const handleExportCsv = useCallback(
    async (groupBy: CsvGroupBy) => {
      const visibleModels = models.filter((m) => m.visible);
      const targetModels = visibleModels.length > 0 ? visibleModels : models;
      if (targetModels.length === 0) return;

      setIsExportingCsv(true);
      workspaceStore.setStatusText(t('app.statusCalculatingCsv'));
      try {
        const entries = targetModels.flatMap((model) =>
          extractSpatialElements(model.id, model.fileName, spatialTrees[model.id])
        );
        const rows: ElementQuantityRow[] = [];
        for (const entry of entries) {
          const ref: ElementRef = { modelId: entry.modelId, expressId: entry.expressId };
          const [details, mesh] = await Promise.all([
            kernel.getElementDetails(ref),
            kernel.elementMesh(entry.modelId, entry.expressId)
          ]);
          const q = resolveElementQuantities(details, mesh);
          rows.push({ ...entry, ...q });
        }

        const csv = buildMedicionesCsv(rows, groupBy);
        const filename = groupBy === 'class' ? t('app.csvFilenameClass') : t('app.csvFilenameStorey');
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
    },
    [models, spatialTrees]
  );

  const handleZoomToSelection = useCallback(async () => {
    if (!selectedRef) return;
    try {
      const mesh = await kernel.elementMesh(selectedRef.modelId, selectedRef.expressId);
      const elemBounds = mesh ? computeElementMeshBounds(mesh.positions) : null;
      if (elemBounds) {
        renderer.fitToBounds(elemBounds, true);
      }
    } catch (err) {
      console.error('Error al encuadrar elemento seleccionado:', err);
    }
  }, [selectedRef]);

  const handleSelectAndFrame = useCallback(
    async (ref: ElementRef) => {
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
    },
    [handleSelectElement]
  );

  const handleViewportFrame = useCallback(() => {
    measure.frame();
    minimapFrames.notify();
    if (snapshotWaitersRef.current.length > 0) {
      const waiters = snapshotWaitersRef.current.splice(0);
      for (const w of waiters) w();
    }
  }, [measure, minimapFrames]);

  const resolveRefToGuid = useCallback(async (ref: ElementRef): Promise<string | null> => {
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
  }, []);

  const handleCancelGlb = useCallback(() => {
    glbAbortControllerRef.current?.abort();
    glbAbortControllerRef.current = null;
  }, []);

  const handleExportGlb = useCallback(async () => {
    const visibleModels = models.filter((m) => m.status === 'ready' && m.visible);
    if (visibleModels.length === 0) {
      workspaceStore.setStatusText(t('app.statusNoVisibleModelsGlb'));
      return;
    }

    glbAbortControllerRef.current?.abort();
    const controller = new AbortController();
    glbAbortControllerRef.current = controller;

    setIsExportingGlb(true);
    setGlbProgress({ completed: 0, total: 0 });
    workspaceStore.setStatusText(t('app.statusPreparingGlb'));

    try {
      const activeColors = displayStore.getActiveColorsByModel();
      const exportInputs: ModelExportInput[] = visibleModels.map((model) => {
        const { others, entries } = modelDisplay(displayRule, model.id, spatialTrees[model.id]);
        return {
          id: model.id,
          visible: model.visible,
          status: model.status,
          displayOthers: others,
          displayEntries: entries,
          colorOverrides: activeColors.get(model.id),
          batchMeta: modelsStore.getBatchMeta(model.id),
          spatialTree: spatialTrees[model.id]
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
      if (glbAbortControllerRef.current === controller) {
        glbAbortControllerRef.current = null;
      }
      setIsExportingGlb(false);
      setGlbProgress(null);
    }
  }, [models, displayRule, spatialTrees, resolveRefToGuid]);

  const resolveGuidToRef = useCallback(
    async (ifcGuid: string): Promise<ElementRef | null> => {
      const trimmed = ifcGuid.trim();
      if (!trimmed) return null;
      const readyModels = models.filter((m) => m.status === 'ready');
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
    },
    [models]
  );

  const captureCanvasSnapshot = useCallback((): Promise<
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

      snapshotWaitersRef.current.push(grab);
      const pose = renderer.getCameraPose();
      if (pose) {
        renderer.setCameraPose(pose);
      }
      setTimeout(grab, 180);
    });
  }, []);

  const handleCaptureBcfViewpoint = useCallback(
    async (index: number): Promise<BcfViewpoint | null> => {
      const camera = renderer.getCameraPose();
      const snapshotResult = await captureCanvasSnapshot();

      const selectedGuids: string[] = [];
      if (selectedRef) {
        const g = await resolveRefToGuid(selectedRef);
        if (g) selectedGuids.push(g);
      }

      const { mode: visMode, refs: exceptionRefs } = collectDisplayExceptionRefs(
        displayRule,
        models,
        spatialTrees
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
      const activePlanes = sectionPlanes(section, bounds);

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
    },
    [captureCanvasSnapshot, selectedRef, resolveRefToGuid, displayRule, models, spatialTrees, section, bounds]
  );

  const handleApplyBcfViewpoint = useCallback(
    async (viewpoint: BcfViewpoint): Promise<void> => {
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
        ghost: displayRule.ghost
      });

      if (interpreted.camera) {
        renderer.setCameraPose(interpreted.camera);
      }
      displayStore.setDisplayRule(interpreted.displayRule);
      sectionStore.setSection(interpreted.sectionState);
      renderer.setSectionPlanes(interpreted.sectionPlanes);
      measure.setPlanes(interpreted.sectionPlanes);

      displayStore.applyBcfColors(interpreted.colorsByModel);
      for (const m of models) {
        renderer.setElementColors(m.id, interpreted.colorsByModel.get(m.id) ?? new Map());
      }

      await handleSelectElement(interpreted.selectedRef, true);
    },
    [resolveGuidToRef, displayRule.ghost, measure, models, handleSelectElement]
  );

  // Locate model on GIS map
  const handleLocateOnGis = useCallback((model: ModelRecord) => {
    workspaceStore.setGisExpanded(true);
    if (model.coordinateReference?.latLng) {
      const [lat, lng] = model.coordinateReference.latLng;
      setTimeout(() => {
        leafletService.setCenter(lat, lng, 16);
      }, 100);
    }
  }, []);

  const handleInspectClashPair = useCallback(
    (entry: ClashDisplayEntry) => {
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
    },
    [handleApplyCompareColors]
  );

  const handleClearClashView = useCallback(() => {
    displayStore.showAll();
    handleClearCompareColors();
  }, [handleClearCompareColors]);

  const handleReloadPatchedModel = useCallback(
    async (modelId: ModelId, patchedBytes: Uint8Array) => {
      const existing = models.find((m) => m.id === modelId);
      const baseName = existing?.fileName ?? `${modelId}.ifc`;
      const file = new File([patchedBytes as Uint8Array<ArrayBuffer>], baseName, {
        type: 'application/octet-stream'
      });
      return await loadIfcFile(file, modelId);
    },
    [models, loadIfcFile]
  );

  const handleSaveClashAsBcf = useCallback(
    async (entry: ClashDisplayEntry) => {
      handleInspectClashPair(entry);
      // Let the renderer draw the isolated and framed pair before capturing the snapshot.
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
        sectionPlanes: sectionPlanes(section, bounds),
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

      bcfSeqRef.current += 1;
      const topic = buildClashBcfTopic(entry, viewpoint, newGuid(), bcfSeqRef.current, {
        title,
        description
      });
      setPendingBcfTopic({ seq: bcfSeqRef.current, topic });
      workspaceStore.setRightTab('bcf');
      workspaceStore.setStatusText(t('clash.bcfSavedStatus'));
    },
    [handleInspectClashPair, captureCanvasSnapshot, resolveRefToGuid, section, bounds]
  );

  return (
    <div className="app-container" data-testid="app-shell">
      <Header
        filePort={filePort}
        onOpenFile={(file) => void loadIfcFile(file)}
        onOpenFiles={(files) => void loadIfcFiles(files)}
        onLoadSample={handleLoadSample}
        onSetPreset={(p) => renderer.setViewPreset(p)}
        onFitView={() => renderer.fitToView()}
        isGisExpanded={isGisExpanded}
        onToggleGis={() => workspaceStore.toggleGis()}
        isWorking={isWorking}
        activeBackend={activeBackend}
        isWebGpuAvailable={activeBackend === 'webgpu'}
      />

      <div className="workspace" data-testid="workspace">
        {/* Left Sidebar */}
        <aside className="panel sidebar-left" data-testid="sidebar-left">
          <div className="panel-tabs">
            <button
              className={`tab-btn ${leftTab === 'models' ? 'active' : ''}`}
              data-testid="tab-models"
              onClick={() => workspaceStore.setLeftTab('models')}
            >
              <Layers size={13} />
              <span>{t('app.tabs.models')}</span>
            </button>
            <button
              className={`tab-btn ${leftTab === 'tree' ? 'active' : ''}`}
              data-testid="tab-tree"
              onClick={() => workspaceStore.setLeftTab('tree')}
            >
              <FolderTree size={13} />
              <span>{t('app.tabs.tree')}</span>
            </button>
            <button
              className={`tab-btn tab-search ${leftTab === 'search' ? 'active' : ''}`}
              data-testid="tab-search"
              onClick={() => workspaceStore.setLeftTab('search')}
            >
              <Search size={13} />
              <span>{t('app.tabs.search')}</span>
            </button>
            <button
              className={`tab-btn tab-compare ${leftTab === 'compare' ? 'active' : ''}`}
              data-testid="tab-compare"
              onClick={() => workspaceStore.setLeftTab('compare')}
            >
              <GitCompareArrows size={13} />
              <span>{t('app.tabs.compare')}</span>
            </button>
            <button
              className={`tab-btn tab-clash ${leftTab === 'clash' ? 'active' : ''}`}
              data-testid="tab-clash"
              onClick={() => workspaceStore.setLeftTab('clash')}
            >
              <AlertTriangle size={13} />
              <span>{t('app.tabs.clash')}</span>
            </button>
          </div>

          <div className="panel-body">
            {leftTab === 'models' && (
              <ModelsPanel
                models={models}
                onToggleVisibility={handleToggleVisibility}
                onRemoveModel={handleRemoveModel}
                onLocateOnGis={handleLocateOnGis}
                onSelectElement={(ref) => void handleSelectElement(ref)}
                onRetryModel={handleRetryModel}
              />
            )}
            {leftTab === 'tree' && (
              <SpatialTreePanel
                models={models}
                spatialTrees={spatialTrees}
                onSelectElement={(ref) => void handleSelectElement(ref)}
                selectedRef={selectedRef}
                onIsolate={handleIsolate}
                onHide={handleHide}
              />
            )}
            {/* Kept mounted, so the search and its results survive a change of tab */}
            <div style={{ display: leftTab === 'search' ? 'block' : 'none' }}>
              <SearchPanel
                models={models}
                spatialTrees={spatialTrees}
                kernel={kernel}
                selectedRef={selectedRef}
                onSelectElement={(ref) => void handleSelectElement(ref)}
                onIsolate={handleIsolate}
                onHide={handleHide}
              />
            </div>
            {/* Kept mounted, so the comparison result survives a change of tab */}
            <div style={{ display: leftTab === 'compare' ? 'block' : 'none' }}>
              <ComparePanel
                models={models}
                kernel={kernel}
                selectedRef={selectedRef}
                onSelectAndFrame={(ref) => void handleSelectAndFrame(ref)}
                onApplyCompareColors={handleApplyCompareColors}
                onClearCompareColors={handleClearCompareColors}
              />
            </div>
            {/* Kept mounted, so clash rules and results survive a change of tab */}
            <div style={{ display: leftTab === 'clash' ? 'block' : 'none' }}>
              <ClashPanel
                models={models}
                spatialTrees={spatialTrees}
                kernel={kernel}
                filePort={filePort}
                onInspectPair={handleInspectClashPair}
                onClearClashView={handleClearClashView}
                onSaveAsBcf={handleSaveClashAsBcf}
                onReloadPatchedModel={handleReloadPatchedModel}
              />
            </div>
          </div>
        </aside>

        {/* Center Viewport */}
        <main className="viewport-center" data-testid="viewport-center">
          <BimViewer
            renderer={renderer}
            onOpenFile={(file) => void loadIfcFile(file)}
            onOpenFiles={(files) => void loadIfcFiles(files)}
            onSelectElement={(ref) => void handleSelectElement(ref)}
            onHoverElement={(ref) => selectionStore.setHoveredRef(ref)}
            onInitError={(err) => workspaceStore.setRendererError(err)}
            hasSelection={selectedRef !== null}
            onZoomToSelection={() => void handleZoomToSelection()}
            onPoint={handleCanvasPoint}
            onPointerMove={measure.hover}
            onFrame={handleViewportFrame}
            statusText={statusText}
            isWorking={isWorking}
            storeys={storeys}
            walkStorey={walkIndex}
            onWalkStorey={handleWalkStorey}
          >
            <MeasureOverlay controller={measure} renderer={renderer} />
            {showMinimap && (
              <Minimap
                kernel={kernel}
                renderer={renderer}
                models={models}
                spatialTrees={spatialTrees}
                frames={minimapFrames}
                storey={walkStorey}
              />
            )}
          </BimViewer>

          {models.length > 0 && (
            <div className="viewport-tools" data-testid="viewport-tools">
              <DisplayBar
                classes={ifcClasses}
                rule={displayRule}
                selectedRef={selectedRef}
                onIsolate={handleIsolate}
                onHide={handleHide}
                onToggleGhost={() => displayStore.toggleGhost()}
                onShowAll={() => displayStore.showAll()}
                onExportGlb={() => void handleExportGlb()}
                onCancelGlb={handleCancelGlb}
                isExportingGlb={isExportingGlb}
                glbProgress={glbProgress}
                showMinimap={showMinimap}
                onToggleMinimap={() => workspaceStore.toggleMinimap()}
              />
              <SectionBar
                section={section}
                bounds={bounds}
                onChange={(next) => sectionStore.setSection(next)}
                isPickingFace={isPickingFace}
                onTogglePickFace={handleTogglePickFace}
              />
              <MeasureBar
                controller={measure}
                onExportCsv={(groupBy) => void handleExportCsv(groupBy)}
                isExportingCsv={isExportingCsv}
              />
              <ColorByBar
                mode={colorByMode}
                propertyName={colorByPropName}
                availableProperties={availableColorProps}
                legend={colorLegend}
                compareActive={colorOverrideMode === 'compare'}
                overrideMode={colorOverrideMode}
                onChangeMode={handleChangeColorByMode}
                onChangePropertyName={(propName) => displayStore.setColorByPropName(propName)}
              />
              <SavedViewsBar
                views={savedViews}
                nextIndex={nextSavedViewIndex}
                onSave={handleSaveView}
                onApply={handleApplySavedView}
                onDelete={handleDeleteSavedView}
              />
            </div>
          )}

          {/* GIS Split Panel (Bottom) */}
          {isGisExpanded && (
            <GisMapPanel
              models={models}
              onClose={() => workspaceStore.setGisExpanded(false)}
            />
          )}
        </main>

        {/* Right Sidebar */}
        <aside className="panel sidebar-right" data-testid="sidebar-right">
          <div className="panel-tabs">
            <button
              className={`tab-btn ${rightTab === 'props' ? 'active' : ''}`}
              data-testid="tab-props"
              onClick={() => workspaceStore.setRightTab('props')}
            >
              <Sliders size={13} />
              <span>{t('app.tabs.properties')}</span>
            </button>
            <button
              className={`tab-btn ${rightTab === 'dxf' ? 'active' : ''}`}
              data-testid="tab-dxf"
              onClick={() => workspaceStore.setRightTab('dxf')}
            >
              <Scissors size={13} />
              <span>{t('app.tabs.dxf')}</span>
            </button>
            <button
              className={`tab-btn tab-ids ${rightTab === 'ids' ? 'active' : ''}`}
              data-testid="tab-ids"
              onClick={() => workspaceStore.setRightTab('ids')}
            >
              <ShieldCheck size={13} />
              <span>{t('app.tabs.ids')}</span>
            </button>
            <button
              className={`tab-btn tab-bcf ${rightTab === 'bcf' ? 'active' : ''}`}
              data-testid="tab-bcf"
              onClick={() => workspaceStore.setRightTab('bcf')}
            >
              <MessageSquareWarning size={13} />
              <span>{t('app.tabs.bcf')}</span>
            </button>
          </div>

          <div className="panel-body">
            {rightTab === 'props' && <PropertiesPanel element={selectedElement} />}
            {rightTab === 'dxf' && (
              <SectionDxfPanel
                models={models}
                kernel={kernel}
                section={section}
                onChangeSection={(next) => sectionStore.setSection(next)}
                isPickingFace={isPickingFace}
                onTogglePickFace={handleTogglePickFace}
                spatialTrees={spatialTrees}
                pickingHeight={heightPick}
                onPickHeight={handlePickHeight}
                pickedHeight={pickedHeight}
              />
            )}
            <div style={{ display: rightTab === 'ids' ? 'block' : 'none' }}>
              <IdsPanel
                models={models}
                spatialTrees={spatialTrees}
                kernel={kernel}
                selectedRef={selectedRef}
                onSelectElement={(ref) => void handleSelectElement(ref, true)}
                onIsolate={handleIsolate}
              />
            </div>
            <div style={{ display: rightTab === 'bcf' ? 'block' : 'none' }}>
              <BcfPanel
                filePort={filePort}
                onCaptureViewpoint={handleCaptureBcfViewpoint}
                onApplyViewpoint={handleApplyBcfViewpoint}
                pendingTopic={pendingBcfTopic}
              />
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
