import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Component } from 'solid-js';
import {
  Scissors,
  Download,
  FileCode,
  FileText,
  CheckCircle,
  RefreshCw,
  MousePointerClick,
  FlipVertical2
} from './icons';
import type { DrawingColouring, DrawingCut, DrawingOptions } from '../../domain/drawings/DrawingTypes';
import type { ColorByMode } from '../viewer/colorByProperty';
import { withDrawingColouring } from '../viewer/colouredKernel';
import type { FilePort } from '../../domain/files/FilePort';
import type {
  ExportedDrawing,
  GeneratedDrawing,
  KernelDiagnostic,
  KernelPort,
  SpatialTree
} from '../../domain/kernel/KernelPort';
import type { ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import { faceCutPlane, type SectionState } from '../viewer/section';
import { planRange, storeyLevels, type PlanBottom } from '../viewer/planDepth';
import {
  checkPdfScaleFit,
  PDF_PAPERS,
  PDF_SCALES,
  svgToPdf,
  type PdfPaper,
  type PdfScale
} from '../viewer/svgToPdf';
import { widenForPreview } from './drawingPreview';
import { formatFixed, formatLength, formatNumber, t } from '../i18n';
import {
  bindAlignmentToModel,
  effectiveStationStep,
  formatStationPk,
  MAX_DRAWING_STATIONS,
  MIN_STATION_STEP_M
} from '../../domain/alignment/landXml';
import { alignmentStore, useStore } from '../stores';
import {
  buildAlignment3dSection,
  buildAlignmentCrossSectionCut,
  developedElevationFrame,
  exportAlignmentSectionsZip,
  generateAlignmentPlanSheet,
  generateDevelopedElevationSheet,
  generateLongitudinalProfileSheet,
  type AlignmentVectorSheet
} from '../viewer/alignmentDrawings';

interface SectionDxfPanelProps {
  models: ModelRecord[];
  kernel: KernelPort;
  filePort: Pick<FilePort, 'saveFile'>;
  section: SectionState;
  onChangeSection: (next: SectionState) => void;
  isPickingFace?: boolean;
  onTogglePickFace?: (active?: boolean) => void;
  spatialTrees?: Record<string, SpatialTree | null | undefined>;
  pickingHeight?: 'top' | 'bottom' | null;
  onPickHeight?: (target: 'top' | 'bottom' | null) => void;
  pickedHeight?: { target: 'top' | 'bottom'; z: number; seq: number } | null;
  /** The 3D view's colour-by choice: the drawing picker starts from it until changed. */
  colorByMode?: ColorByMode;
  colorByPropName?: string;
  availableColorProps?: readonly string[];
  /** Builds the colouring of a drawing of `modelIds`; `undefined` for a plain drawing. */
  resolveDrawingColouring?: (
    mode: ColorByMode,
    propName: string,
    modelIds: readonly ModelId[]
  ) => Promise<DrawingColouring | undefined>;
}

type BottomMode = 'storey' | 'height' | 'none';
const CUT_ABOVE_FLOOR = 1.2;
type DepthMode = 'auto' | 'none' | 'custom';
type CutPreset = 'plan' | 'section-x' | 'section-y' | 'face' | 'alignment';
type AlignmentDrawingMode = 'cross-section' | 'developed-elevation' | 'plan-pk' | 'profile';

const OMITS_MODEL = new Set([
  'drawing-model-lost',
  'map-frame-no-georeference',
  'map-frame-crs-mismatch',
  'bad-drawing-chunk'
]);

function drawingStatus(diagnostics: readonly KernelDiagnostic[]): string {
  const warnings = diagnostics.filter((item) => item.severity !== 'info');
  if (warnings.length === 0) return t('sectionDxf.drawingOk');
  const summary = t('sectionDxf.drawingWarnings', { count: warnings.length });
  const incomplete = warnings.some(
    (item) => item.code === 'projection-truncated' || item.code === 'projection-skipped'
  );
  return incomplete ? t('sectionDxf.drawingWarningsIncomplete', { summary }) : summary;
}

export const SectionDxfPanel: Component<SectionDxfPanelProps> = (props) => {
  const [cutPreset, setCutPreset] = createSignal<CutPreset>('plan');
  const [position, setPosition] = createSignal<number>(1.2);
  const [depthStr, setDepthStr] = createSignal<string>('0');
  const [depthMode, setDepthMode] = createSignal<DepthMode>('auto');
  /**
   * Projection depth to send: undefined = unlimited (only from the "Sin límite" options),
   * a number >= 0 for "Personalizada" (0 = the cut alone), or null when the typed value is
   * not a valid length, so a bad entry never silently becomes unlimited.
   */
  const selectedDepth = (): number | undefined | null => {
    if (depthMode() !== 'custom') return undefined;
    const raw = depthStr().trim();
    const value = raw === '' ? NaN : Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
  };
  const [bottomMode, setBottomMode] = createSignal<BottomMode>('storey');
  const [bottomStr, setBottomStr] = createSignal<string>('');
  const [includeHidden, setIncludeHidden] = createSignal<boolean>(true);
  const [includeHatching, setIncludeHatching] = createSignal<boolean>(true);
  const [includeSpaceLabels, setIncludeSpaceLabels] = createSignal<boolean>(false);
  const [includeDimensions, setIncludeDimensions] = createSignal<boolean>(false);
  // Colour by property: follows the 3D view's choice until the user picks one here.
  const [colourMode, setColourMode] = createSignal<ColorByMode>(props.colorByMode ?? 'none');
  const [colourProp, setColourProp] = createSignal<string>(props.colorByPropName ?? '');
  const [colourChosen, setColourChosen] = createSignal(false);
  createEffect(() => {
    const mode = props.colorByMode ?? 'none';
    const prop = props.colorByPropName ?? '';
    if (!colourChosen()) {
      setColourMode(mode);
      setColourProp(prop);
    }
  });
  const drawingColouring = async (modelIds: readonly ModelId[]) => {
    if (!props.resolveDrawingColouring || colourMode() === 'none') return undefined;
    setStatusMessage(t('sectionDxf.colourResolving'));
    return props.resolveDrawingColouring(colourMode(), colourProp(), modelIds);
  };
  const [pdfScale, setPdfScale] = createSignal<PdfScale>(100);
  const [pdfPaper, setPdfPaper] = createSignal<PdfPaper>('A4');
  const [isGenerating, setIsGenerating] = createSignal<boolean>(false);
  const [statusMessage, setStatusMessage] = createSignal<string>('');
  const [previewSvg, setPreviewSvg] = createSignal<string | null>(null);
  const [currentDrawing, setCurrentDrawing] = createSignal<GeneratedDrawing | null>(null);
  const [drawingModelIds, setDrawingModelIds] = createSignal<ModelId[]>([]);
  const [drawingFirstModelFileName, setDrawingFirstModelFileName] = createSignal<string | null>(null);
  const [customVectorSheet, setCustomVectorSheet] = createSignal<AlignmentVectorSheet | null>(null);

  // L2: Alignment drawing controls backed by shared alignmentStore
  const alignmentState = useStore(alignmentStore);
  const alignmentEntries = () => alignmentState().entries;
  const activeAlignmentEntry = createMemo(() => {
    const st = alignmentState();
    return st.entries.find((e) => e.id === st.activeId) ?? st.entries[0] ?? null;
  });
  const primaryModel = createMemo(
    () => props.models.find((m) => m.status === 'ready') ?? props.models[0] ?? null
  );
  const boundAlignment = createMemo(() => {
    const entry = activeAlignmentEntry();
    if (!entry) return null;
    const ownerModel = entry.modelId
      ? props.models.find((m) => m.id === entry.modelId) ?? primaryModel()
      : primaryModel();
    return bindAlignmentToModel(entry.alignment, ownerModel?.coordinateReference, ownerModel?.bounds);
  });
  const [alignMode, setAlignMode] = createSignal<AlignmentDrawingMode>('cross-section');
  const [alignPk, setAlignPk] = createSignal<number>(0);
  const [alignStartPk, setAlignStartPk] = createSignal<number>(0);
  const [alignEndPk, setAlignEndPk] = createSignal<number>(100);
  const [alignStepM, setAlignStepM] = createSignal<number>(20);
  /** Spacing actually used when the PK range needs more than MAX_DRAWING_STATIONS; null otherwise. */
  const widenedStepM = createMemo(() => {
    const bound = boundAlignment();
    if (!bound) return null;
    const a = bound.alignment;
    const s0 = Math.max(a.staStart, Math.min(alignStartPk(), alignEndPk()));
    const s1 = Math.min(a.staEnd, Math.max(alignStartPk(), alignEndPk()));
    const step = Math.max(MIN_STATION_STEP_M, alignStepM());
    const eff = effectiveStationStep(Math.max(0, s1 - s0), step);
    return eff > step + 1e-9 ? eff : null;
  });
  const [alignVExag, setAlignVExag] = createSignal<number>(5);
  const [devOffsetM, setDevOffsetM] = createSignal<number>(0);
  const [devLookSide, setDevLookSide] = createSignal<'right' | 'left'>('right');
  const [batchBusy, setBatchBusy] = createSignal<boolean>(false);

  // Its own memo: hiding it, for one, makes another entry of the same alignment, and what was typed must stay.
  const activeAlignmentId = createMemo(() => activeAlignmentEntry()?.id);
  createEffect(
    on(
      activeAlignmentId,
      () => {
        const entry = activeAlignmentEntry();
        if (!entry) return;
        const al = entry.alignment;
        const mid = Number(((al.staStart + al.staEnd) / 2).toFixed(2));
        setAlignPk(mid);
        setAlignStartPk(Number(al.staStart.toFixed(2)));
        setAlignEndPk(Number(al.staEnd.toFixed(2)));
        setAlignStepM(Math.max(5, Math.round(al.length / 8)));
      }
    )
  );

  let mounted = true;
  onCleanup(() => {
    mounted = false;
    const drawing = currentDrawing();
    if (drawing) {
      void props.kernel.discardDrawing(drawing.drawingId);
    }
  });

  const downloadBytes = (content: string | Uint8Array, mimeType: string, filename: string): void => {
    const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase() : '';
    void props.filePort.saveFile({
      defaultName: filename,
      content,
      mimeType,
      filterName: ext ? ext.toUpperCase() : undefined,
      extensions: ext ? [ext] : undefined
    });
  };

  const downloadExportedDrawing = (res: ExportedDrawing): void => {
    downloadBytes(res.content, res.mimeType, res.filename);
  };

  // Automatically switch preset to 'face' only when section.mode or section.face actually changes
  createEffect(
    on([() => props.section.mode, () => props.section.face], ([mode, face]) => {
      if (mode === 'face' && face && cutPreset() !== 'alignment') {
        setCutPreset('face');
      }
    })
  );

  // When a model that a shown drawing came from is closed, clear preview, status, and discard drawing
  createEffect(() => {
    const drawing = currentDrawing();
    const ids = drawingModelIds();
    if (!drawing || ids.length === 0) return;
    const currentModelIds = new Set(props.models.map((m) => m.id));
    if (ids.some((id) => !currentModelIds.has(id))) {
      void props.kernel.discardDrawing(drawing.drawingId);
      setCurrentDrawing(null);
      setPreviewSvg(null);
      setStatusMessage('');
      setDrawingModelIds([]);
      setDrawingFirstModelFileName(null);
    }
  });

  const trees = createMemo(() => {
    const st = props.spatialTrees ?? {};
    const visibleTrees = props.models.filter((m) => m.visible).map((m) => st[m.id]);
    return visibleTrees.length ? visibleTrees : props.models.map((m) => st[m.id]);
  });

  const storeys = createMemo(() =>
    storeyLevels(trees())
      .sort((a, b) => a.level - b.level)
      .filter((storey, i, all) => i === 0 || storey.name !== all[i - 1].name || storey.level !== all[i - 1].level)
  );

  const range = createMemo(() => {
    const bm = bottomMode();
    const bs = bottomStr();
    const bottom: PlanBottom =
      bm === 'none'
        ? { kind: 'none' }
        : bm === 'height'
          ? { kind: 'height', height: bs.trim() === '' ? Number.NaN : parseFloat(bs) }
          : { kind: 'storey' };
    return planRange(position(), bottom, trees());
  });

  // A height picked on the model fills the end it was picked for.
  createEffect(
    on(
      () => props.pickedHeight?.seq,
      () => {
        const picked = props.pickedHeight;
        if (!picked) return;
        if (picked.target === 'top') {
          setPosition(Number(picked.z.toFixed(3)));
        } else {
          setBottomMode('height');
          setBottomStr(picked.z.toFixed(3));
        }
      },
      { defer: true }
    )
  );

  const showRangeIn3d = () => {
    const curRange = range();
    const boxes = props.models.filter((m) => m.bounds).map((m) => m.bounds!);
    if (boxes.length === 0 || curRange.error) return;
    const low = {
      x: Math.min(...boxes.map((b) => b.min.x)),
      y: Math.min(...boxes.map((b) => b.min.y)),
      z: Math.min(...boxes.map((b) => b.min.z))
    };
    const high = {
      x: Math.max(...boxes.map((b) => b.max.x)),
      y: Math.max(...boxes.map((b) => b.max.y))
    };
    props.onChangeSection({
      ...props.section,
      mode: 'box',
      boxMin: { x: low.x, y: low.y, z: curRange.bottom ?? low.z },
      boxMax: { x: high.x, y: high.y, z: position() }
    });
  };

  const handleCutAlignmentIn3d = () => {
    const bound = boundAlignment();
    if (!bound) return;
    const spec = buildAlignmentCrossSectionCut(bound, alignPk(), {
      bounds: primaryModel()?.bounds
    });
    props.onChangeSection(buildAlignment3dSection(props.section, spec));
    setStatusMessage(t('alignments.cut3dAppliedStatus', { pk: spec.pkLabel }));
  };

  const handleExportAlignmentBatchZip = async () => {
    const bound = boundAlignment();
    const visibleIds = props.models.filter((m) => m.visible).map((m) => m.id);
    const modelIds = visibleIds.length > 0 ? visibleIds : props.models.map((m) => m.id);
    if (!bound || modelIds.length === 0) return;
    const depth = selectedDepth();
    if (depth === null) {
      setStatusMessage(t('sectionDxf.depthInvalid'));
      return;
    }
    setBatchBusy(true);
    setStatusMessage(t('sectionDxf.statusComputing'));
    try {
      const kernel = withDrawingColouring(props.kernel, await drawingColouring(modelIds));
      const res = await exportAlignmentSectionsZip(modelIds, bound, kernel, {
        startStation: Math.min(alignStartPk(), alignEndPk()),
        endStation: Math.max(alignStartPk(), alignEndPk()),
        stepMeters: Math.max(MIN_STATION_STEP_M, alignStepM()),
        depth,
        bounds: primaryModel()?.bounds,
        includeHiddenLines: includeHidden(),
        includeHatching: includeHatching(),
        onProgress: (phase, pct) => {
          if (mounted) setStatusMessage(t('sectionDxf.statusStageProgress', { stage: phase, pct }));
        }
      });
      downloadBytes(res.zipBytes, 'application/zip', res.fileName);
      if (mounted) {
        setStatusMessage(
          res.combinedDxfPath
            ? t('alignments.batchZipDoneCombined', { count: res.sections.length, file: res.combinedDxfPath })
            : t('alignments.batchZipDone', { count: res.sections.length })
        );
      }
    } catch (err) {
      if (mounted) {
        setStatusMessage(
          t('sectionDxf.statusError', {
            message: err instanceof Error ? err.message : t('common.unknownError')
          })
        );
      }
    } finally {
      if (mounted) setBatchBusy(false);
    }
  };

  const handleGenerate = async () => {
    const preset = cutPreset();
    if (preset === 'alignment' && (alignMode() === 'plan-pk' || alignMode() === 'profile')) {
      const bound = boundAlignment();
      if (!bound) return;
      const startSta = Math.min(alignStartPk(), alignEndPk());
      const endSta = Math.max(alignStartPk(), alignEndPk());
      const step = Math.max(MIN_STATION_STEP_M, alignStepM());
      const sheet =
        alignMode() === 'plan-pk'
          ? generateAlignmentPlanSheet(bound, {
              stepMeters: step,
              startStation: startSta,
              endStation: endSta,
              modelBoxes: props.models
                .filter((m) => m.bounds)
                .map((m) => ({ name: m.fileName, bounds: m.bounds! }))
            })
          : generateLongitudinalProfileSheet(bound, {
              stepMeters: step,
              startStation: startSta,
              endStation: endSta,
              verticalExaggeration: alignVExag(),
              modelBounds: primaryModel()?.bounds ?? null
            });
      // The kernel drawing no longer matches the sheet on screen: drop it so no export uses it.
      const prevDrawing = currentDrawing();
      if (prevDrawing) {
        void props.kernel.discardDrawing(prevDrawing.drawingId);
        setCurrentDrawing(null);
      }
      setCustomVectorSheet(sheet);
      setPreviewSvg(sheet.svg);
      setStatusMessage(
        alignMode() === 'plan-pk'
          ? t('alignments.planPkDone', { count: sheet.stationCount })
          : t('alignments.profileDone', { count: sheet.stationCount })
      );
      return;
    }

    if (preset === 'alignment' && alignMode() === 'developed-elevation') {
      const bound = boundAlignment();
      if (!bound) return;
      const visibleIds = props.models.filter((m) => m.visible).map((m) => m.id);
      const modelIds = visibleIds.length > 0 ? visibleIds : props.models.map((m) => m.id);
      if (modelIds.length === 0) {
        alert(t('sectionDxf.alertNoMeshes'));
        return;
      }
      const chosenDepth = selectedDepth();
      if (chosenDepth === null) {
        setStatusMessage(t('sectionDxf.depthInvalid'));
        return;
      }
      setIsGenerating(true);
      setCustomVectorSheet(null);
      setStatusMessage(t('sectionDxf.statusComputing'));
      const started = performance.now();
      try {
        const startSta = Math.min(alignStartPk(), alignEndPk());
        const endSta = Math.max(alignStartPk(), alignEndPk());
        const step = Math.max(MIN_STATION_STEP_M, alignStepM());
        const rawMat = primaryModel()?.coordinateReference?.localToMap;
        const verticalShiftZ = rawMat && rawMat.length === 16 ? rawMat[14] : 0;
        const verticalScaleZ = rawMat && rawMat.length === 16 ? rawMat[10] : 1;
        const frame = developedElevationFrame(
          props.models.filter((m) => modelIds.includes(m.id))
        );
        const kernel = withDrawingColouring(props.kernel, await drawingColouring(modelIds));
        const sheet = await generateDevelopedElevationSheet(bound, modelIds, kernel, {
          frame,
          startStation: startSta,
          endStation: endSta,
          stepMeters: step,
          lateralOffset: devOffsetM(),
          lookSide: devLookSide(),
          depth: chosenDepth,
          includeHiddenLines: includeHidden(),
          includeHatching: includeHatching(),
          verticalShiftZ,
          verticalScaleZ,
          onProgress: (stage, pct) => {
            if (mounted) {
              setStatusMessage(t('sectionDxf.statusStageProgress', { stage, pct }));
            }
          }
        });
        if (!mounted) return;
        const prev = currentDrawing();
        if (prev) {
          void props.kernel.discardDrawing(prev.drawingId);
          setCurrentDrawing(null);
        }
        setCustomVectorSheet(sheet);
        setPreviewSvg(widenForPreview(sheet.svg));
        const elapsedSec = formatNumber((performance.now() - started) / 1000, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1
        });
        const baseStatus = sheet.hasGeometry
          ? t('alignments.developedDone', { count: sheet.stationCount })
          : t('alignments.developedEmpty');
        setStatusMessage(
          t('sectionDxf.statusDoneWithDuration', { status: baseStatus, seconds: elapsedSec })
        );
      } catch (err) {
        if (mounted) {
          setStatusMessage(
            t('sectionDxf.statusError', {
              message: err instanceof Error ? err.message : t('common.unknownError')
            })
          );
        }
      } finally {
        if (mounted) setIsGenerating(false);
      }
      return;
    }

    const visibleIds = props.models.filter((m) => m.visible).map((m) => m.id);
    const modelIds = visibleIds.length > 0 ? visibleIds : props.models.map((m) => m.id);
    if (modelIds.length === 0) {
      alert(t('sectionDxf.alertNoMeshes'));
      return;
    }

    setIsGenerating(true);
    setCustomVectorSheet(null);
    setStatusMessage(t('sectionDxf.statusComputing'));
    const started = performance.now();

    let generated: GeneratedDrawing | null = null;
    try {
      const curRange = range();
      if (preset === 'plan' && curRange.error) {
        setStatusMessage(curRange.error);
        setIsGenerating(false);
        return;
      }
      const chosenDepth = preset === 'plan' ? curRange.depth : selectedDepth();
      if (chosenDepth === null) {
        setStatusMessage(t('sectionDxf.depthInvalid'));
        setIsGenerating(false);
        return;
      }
      const depth = chosenDepth;

      let cut: DrawingCut;
      if (preset === 'alignment') {
        const bound = boundAlignment();
        if (!bound) {
          setIsGenerating(false);
          return;
        }
        const spec = buildAlignmentCrossSectionCut(bound, alignPk(), {
          depth,
          bounds: primaryModel()?.bounds
        });
        cut = spec.cut;
      } else if (preset === 'face') {
        const resolvedFace = faceCutPlane(props.section);
        if (!resolvedFace) {
          setStatusMessage(t('sectionDxf.statusPickFaceFirst'));
          setIsGenerating(false);
          return;
        }
        cut = {
          kind: 'plane',
          origin: resolvedFace.origin,
          normal: resolvedFace.normal,
          ...(depth !== undefined ? { depth } : {})
        };
      } else if (preset === 'plan') {
        cut = { kind: 'plan', elevation: position(), ...(depth !== undefined ? { depth } : {}) };
      } else {
        cut = {
          kind: 'section',
          axis: preset === 'section-x' ? 'x' : 'y',
          position: position(),
          look: 'positive',
          ...(depth !== undefined ? { depth } : {})
        };
      }

      const options: DrawingOptions = {
        cut,
        frame: { kind: 'project' },
        includeProjection: true,
        includeHiddenLines: includeHidden(),
        includeHatching: includeHatching(),
        ...(preset === 'plan' && includeSpaceLabels() ? { includeSpaceLabels: true } : {}),
        ...(preset === 'plan' && includeDimensions() ? { includeDimensions: true } : {})
      };
      const colouring = await drawingColouring(modelIds);
      if (colouring) options.colouring = colouring;

      generated = await props.kernel.generateDrawing(modelIds, options, (stage, pct) => {
        if (mounted) {
          setStatusMessage(t('sectionDxf.statusStageProgress', { stage, pct }));
        }
      });

      if (!mounted) {
        void props.kernel.discardDrawing(generated.drawingId);
        return;
      }

      const svgRes = await props.kernel.exportDrawing(generated.drawingId, {
        format: 'svg',
        fileName: 'preview',
        units: 'm',
        showHiddenLines: includeHidden(),
        showHatching: includeHatching()
      });

      if (!mounted) {
        void props.kernel.discardDrawing(generated.drawingId);
        return;
      }

      const svgText =
        typeof svgRes.content === 'string'
          ? svgRes.content
          : new TextDecoder().decode(svgRes.content);

      const prevDrawing = currentDrawing();
      if (prevDrawing) {
        void props.kernel.discardDrawing(prevDrawing.drawingId);
      }

      const omitted = generated.diagnostics
        .filter((item) => OMITS_MODEL.has(item.code))
        .map((item) => item.modelId);
      const drawnIds = modelIds.filter((id) => !omitted.includes(id));
      const firstModel = props.models.find((m) => m.id === drawnIds[0]);
      setDrawingFirstModelFileName(firstModel ? firstModel.fileName : null);
      setDrawingModelIds(drawnIds);
      setCurrentDrawing(generated);
      setPreviewSvg(svgText);
      const seconds = formatNumber((performance.now() - started) / 1000, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1
      });
      setStatusMessage(
        t('sectionDxf.statusDoneWithDuration', {
          status: drawingStatus(generated.diagnostics),
          seconds
        })
      );
    } catch (err) {
      if (generated && !mounted) {
        void props.kernel.discardDrawing(generated.drawingId);
      }
      if (mounted) {
        console.error(err);
        setStatusMessage(
          t('sectionDxf.statusError', {
            message: err instanceof Error ? err.message : t('common.unknownError')
          })
        );
      }
    } finally {
      if (mounted) {
        setIsGenerating(false);
      }
    }
  };

  const handleExport = async (format: 'dxf' | 'svg') => {
    const customSheet = customVectorSheet();
    if (customSheet) {
      if (format === 'dxf') {
        downloadBytes(customSheet.dxf, 'application/dxf', `${customSheet.fileBaseName}.dxf`);
      } else {
        downloadBytes(customSheet.svg, 'image/svg+xml;charset=utf-8', `${customSheet.fileBaseName}.svg`);
      }
      return;
    }
    const drawing = currentDrawing();
    if (!drawing) {
      alert(t('sectionDxf.alertNoDrawing'));
      return;
    }
    try {
      const firstName = drawingFirstModelFileName();
      const baseName = firstName ? firstName.replace(/\.ifc$/i, '') : 'plano-ifc';
      const fileName = `${baseName}-${cutPreset()}`;

      const res = await props.kernel.exportDrawing(drawing.drawingId, {
        format,
        fileName,
        crsComment: drawing.crsId,
        units: 'm',
        showHiddenLines: includeHidden(),
        showHatching: includeHatching()
      });

      downloadExportedDrawing(res);
    } catch (err) {
      alert(err instanceof Error ? err.message : t('sectionDxf.alertExportError'));
    }
  };

  const handleExportPdf = async () => {
    // L2/L3 alignment sheets are built in the page: print the sheet on screen, not a kernel drawing.
    const customSheet = customVectorSheet();
    if (customSheet) {
      try {
        const pdfBytes = svgToPdf(customSheet.svg, {
          scale: pdfScale(),
          paper: pdfPaper(),
          title: customSheet.fileBaseName,
          footerLabel: t('sectionDxf.pdfFooter', { scale: pdfScale(), paper: pdfPaper() })
        });
        downloadBytes(pdfBytes, 'application/pdf', `${customSheet.fileBaseName}.pdf`);
      } catch (err) {
        alert(err instanceof Error ? err.message : t('sectionDxf.alertExportError'));
      }
      return;
    }
    const drawing = currentDrawing();
    if (!drawing) {
      alert(t('sectionDxf.alertNoDrawing'));
      return;
    }
    try {
      const firstName = drawingFirstModelFileName();
      const baseName = firstName ? firstName.replace(/\.ifc$/i, '') : 'plano-ifc';
      const fileName = `${baseName}-${cutPreset()}`;

      const res = await props.kernel.exportDrawing(drawing.drawingId, {
        format: 'svg',
        fileName,
        crsComment: drawing.crsId,
        units: 'm',
        showHiddenLines: includeHidden(),
        showHatching: includeHatching()
      });

      const svgText =
        typeof res.content === 'string' ? res.content : new TextDecoder().decode(res.content);
      const pdfBytes = svgToPdf(svgText, {
        scale: pdfScale(),
        paper: pdfPaper(),
        title: fileName,
        footerLabel: t('sectionDxf.pdfFooter', { scale: pdfScale(), paper: pdfPaper() })
      });
      downloadBytes(pdfBytes, 'application/pdf', `${fileName}.pdf`);
    } catch (err) {
      alert(err instanceof Error ? err.message : t('sectionDxf.alertExportError'));
    }
  };

  const resolvedFace = createMemo(() => faceCutPlane(props.section));
  const pdfScaleFits = createMemo(() => {
    const svg = previewSvg();
    return svg
      ? new Map(PDF_SCALES.map((scale) => [scale, checkPdfScaleFit(svg, scale, pdfPaper())]))
      : null;
  });
  const currentPdfFit = createMemo(() => pdfScaleFits()?.get(pdfScale()) ?? null);

  return (
    <div style={{ 'font-size': '13px' }}>
      <div style={{ 'margin-bottom': '8px' }}>
        <label style={{ display: 'block', 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '4px', 'font-weight': 600 }}>
          {t('sectionDxf.cutTypeLabel')}
        </label>
        <select
          class="select dxf-cut-preset"
          style={{ width: '100%' }}
          value={cutPreset()}
          onChange={(e) => {
            const next = e.currentTarget.value as CutPreset;
            setCutPreset(next);
            if (next === 'face' && props.section.mode !== 'face') {
              props.onChangeSection({ ...props.section, mode: 'face' });
              if (!props.section.face) {
                props.onTogglePickFace?.(true);
              }
            }
          }}
        >
          <option value="plan">{t('sectionDxf.presetPlan')}</option>
          <option value="section-x">{t('sectionDxf.presetSectionX')}</option>
          <option value="section-y">{t('sectionDxf.presetSectionY')}</option>
          <option value="face">{t('sectionDxf.presetFace')}</option>
          <option value="alignment">{t('alignments.presetAlignment')}</option>
        </select>
      </div>

      <Show when={cutPreset() === 'alignment'}>
        <div
          data-testid="alignment-drawing-controls"
          style={{ 'margin-bottom': '10px', display: 'flex', 'flex-direction': 'column', gap: '8px' }}
        >
          <Show
            when={activeAlignmentEntry()}
            fallback={
              <div
                style={{
                  padding: '8px',
                  background: 'rgba(15, 23, 42, 0.5)',
                  'border-radius': '6px',
                  'font-size': '11px',
                  color: 'var(--text-muted)',
                  'line-height': 1.4
                }}
              >
                {t('alignments.noAlignmentHint')}
              </div>
            }
          >
            {(entry) => (
              <>
                <Show when={alignmentEntries().length > 1}>
                  <div>
                    <label style={{ display: 'block', 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '4px', 'font-weight': 600 }}>
                      {t('alignments.activeLabel')}
                    </label>
                    <select
                      class="select"
                      style={{ width: '100%' }}
                      value={entry().id}
                      onChange={(e) => alignmentStore.setActiveId(e.currentTarget.value)}
                    >
                      <For each={alignmentEntries()}>
                        {(item) => (
                          <option value={item.id}>
                            {item.alignment.desc && item.alignment.desc !== item.alignment.name
                              ? `${item.alignment.name} — ${item.alignment.desc}`
                              : item.alignment.name}
                          </option>
                        )}
                      </For>
                    </select>
                  </div>
                </Show>

                <div>
                  <label style={{ display: 'block', 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '4px', 'font-weight': 600 }}>
                    {t('alignments.modeLabel')}
                  </label>
                  <select
                    class="select"
                    data-testid="align-drawing-mode"
                    style={{ width: '100%' }}
                    value={alignMode()}
                    onChange={(e) => setAlignMode(e.currentTarget.value as AlignmentDrawingMode)}
                  >
                    <option value="cross-section">{t('alignments.modeCrossSection')}</option>
                    <option value="developed-elevation">{t('alignments.modeDevelopedElevation')}</option>
                    <option value="plan-pk">{t('alignments.modePlanPk')}</option>
                    <option value="profile">{t('alignments.modeProfile')}</option>
                  </select>
                </div>

                <Show when={alignMode() === 'developed-elevation'}>
                  <div style={{ display: 'grid', 'grid-template-columns': '1fr 1fr', gap: '6px' }}>
                    <label
                      style={{ display: 'flex', 'flex-direction': 'column', gap: '3px', 'font-size': '10px', color: 'var(--text-muted)' }}
                      title={t('alignments.devOffsetTitle')}
                    >
                      <span>{t('alignments.devOffsetLabel')}</span>
                      <input
                        type="number"
                        step="0.5"
                        class="select"
                        style={{ width: '100%', padding: '4px 6px', 'font-size': '11px' }}
                        data-testid="align-dev-offset"
                        value={devOffsetM()}
                        onInput={(e) => {
                          const v = parseFloat(e.currentTarget.value);
                          if (Number.isFinite(v)) setDevOffsetM(v);
                        }}
                      />
                    </label>
                    <label style={{ display: 'flex', 'flex-direction': 'column', gap: '3px', 'font-size': '10px', color: 'var(--text-muted)' }}>
                      <span>{t('alignments.devLookLabel')}</span>
                      <select
                        class="select"
                        style={{ width: '100%', padding: '4px 6px', 'font-size': '11px' }}
                        data-testid="align-dev-look"
                        value={devLookSide()}
                        onChange={(e) => setDevLookSide(e.currentTarget.value as 'right' | 'left')}
                      >
                        <option value="right">{t('alignments.devLookRight')}</option>
                        <option value="left">{t('alignments.devLookLeft')}</option>
                      </select>
                    </label>
                  </div>
                </Show>

                <Show when={alignMode() === 'cross-section'}>
                  <div>
                    <div style={{ display: 'flex', 'justify-content': 'space-between', 'margin-bottom': '4px' }}>
                      <label style={{ 'font-size': '11px', color: 'var(--text-muted)', 'font-weight': 600 }}>
                        {t('alignments.pkLabel')}
                      </label>
                      <span class="tabular-nums" style={{ 'font-family': 'var(--font-mono)', color: 'var(--accent-text)', 'font-size': '11px' }}>
                        {formatStationPk(alignPk())}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <input
                        type="number"
                        step="1"
                        class="select"
                        data-testid="align-pk-input"
                        style={{ flex: 1 }}
                        value={alignPk()}
                        onInput={(e) => setAlignPk(parseFloat(e.currentTarget.value) || 0)}
                        onChange={(e) => setAlignPk(parseFloat(e.currentTarget.value) || 0)}
                      />
                      <button
                        type="button"
                        class="btn btn-secondary btn-sm"
                        data-testid="align-cut-3d-btn"
                        disabled={props.models.length === 0}
                        onClick={handleCutAlignmentIn3d}
                        title={t('alignments.cut3dTitle')}
                      >
                        <Scissors size={13} />
                        <span>{t('alignments.cut3dBtn')}</span>
                      </button>
                    </div>
                  </div>
                </Show>

                <div style={{ display: 'grid', 'grid-template-columns': '1fr 1fr 1fr', gap: '6px' }}>
                  <label style={{ display: 'flex', 'flex-direction': 'column', gap: '3px', 'font-size': '10px', color: 'var(--text-muted)' }}>
                    <span>{t('alignments.pkRangeStartLabel')}</span>
                    <input
                      type="number"
                      step="5"
                      class="select"
                      style={{ width: '100%', padding: '4px 6px', 'font-size': '11px' }}
                      data-testid="align-pk-start"
                      value={alignStartPk()}
                      onInput={(e) => setAlignStartPk(parseFloat(e.currentTarget.value) || 0)}
                    />
                  </label>
                  <label style={{ display: 'flex', 'flex-direction': 'column', gap: '3px', 'font-size': '10px', color: 'var(--text-muted)' }}>
                    <span>{t('alignments.pkRangeEndLabel')}</span>
                    <input
                      type="number"
                      step="5"
                      class="select"
                      style={{ width: '100%', padding: '4px 6px', 'font-size': '11px' }}
                      data-testid="align-pk-end"
                      value={alignEndPk()}
                      onInput={(e) => setAlignEndPk(parseFloat(e.currentTarget.value) || 0)}
                    />
                  </label>
                  <label style={{ display: 'flex', 'flex-direction': 'column', gap: '3px', 'font-size': '10px', color: 'var(--text-muted)' }}>
                    <span>{t('alignments.pkStepLabel')}</span>
                    <input
                      type="number"
                      min={MIN_STATION_STEP_M}
                      step="any"
                      class="select"
                      style={{ width: '100%', padding: '4px 6px', 'font-size': '11px' }}
                      data-testid="align-pk-step"
                      value={alignStepM()}
                      onInput={(e) => {
                        // Ignore partial input such as "0." or "0.0" so typing 0.15 is not overwritten.
                        const v = parseFloat(e.currentTarget.value);
                        if (Number.isFinite(v) && v >= MIN_STATION_STEP_M) setAlignStepM(v);
                      }}
                    />
                  </label>
                </div>
                <Show when={widenedStepM()}>
                  {(eff) => (
                    <div style={{ 'font-size': '10px', color: 'var(--warning, #f59e0b)' }}>
                      {t('alignments.stepWidened', {
                        step: formatFixed(eff(), 3),
                        max: MAX_DRAWING_STATIONS
                      })}
                    </div>
                  )}
                </Show>

                <Show when={alignMode() === 'profile'}>
                  <label style={{ display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', gap: '8px', 'font-size': '11px', color: 'var(--text-muted)' }}>
                    <span>{t('alignments.vExagLabel')}</span>
                    <select
                      class="select"
                      style={{ width: '90px', padding: '4px 6px', 'font-size': '11px' }}
                      value={alignVExag()}
                      onChange={(e) => setAlignVExag(Number(e.currentTarget.value))}
                    >
                      <option value={1}>{t('alignments.vExagOption', { factor: 1 })}</option>
                      <option value={2}>{t('alignments.vExagOption', { factor: 2 })}</option>
                      <option value={5}>{t('alignments.vExagOption', { factor: 5 })}</option>
                      <option value={10}>{t('alignments.vExagOption', { factor: 10 })}</option>
                    </select>
                  </label>
                </Show>

                <Show when={alignMode() === 'cross-section'}>
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm"
                    data-testid="align-batch-zip-btn"
                    style={{ width: '100%', 'justify-content': 'center' }}
                    disabled={batchBusy() || props.models.length === 0}
                    onClick={() => void handleExportAlignmentBatchZip()}
                    title={t('alignments.batchZipTitle')}
                  >
                    <Download size={13} />
                    <span>{t('alignments.batchZipBtn')}</span>
                  </button>
                </Show>
              </>
            )}
          </Show>
        </div>
      </Show>

      <Show when={cutPreset() !== 'alignment'}>
      <Show
        when={cutPreset() !== 'face'}
        fallback={
          <div style={{ 'margin-bottom': '12px', display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                type="button"
                class={`btn btn-secondary dxf-pick-face-btn ${props.isPickingFace ? 'active' : ''}`}
                style={{ flex: 1, 'justify-content': 'center', padding: '7px 10px' }}
                disabled={props.models.length === 0}
                onClick={() => props.onTogglePickFace?.(!props.isPickingFace)}
              >
                <MousePointerClick size={14} />
                <span>
                  {props.isPickingFace
                    ? t('sectionDxf.pickingFacePrompt')
                    : props.section.face
                      ? t('sectionDxf.pickAnotherFace3d')
                      : t('sectionDxf.pickFace3d')}
                </span>
              </button>
              <Show when={props.section.face}>
                <button
                  type="button"
                  class={`btn btn-secondary dxf-face-flip ${props.section.flip ? 'active' : ''}`}
                  aria-pressed={props.section.flip}
                  onClick={() =>
                    props.onChangeSection({
                      ...props.section,
                      mode: 'face',
                      flip: !props.section.flip
                    })
                  }
                  title={t('sectionDxf.flipFaceTitle')}
                >
                  <FlipVertical2 size={14} />
                  <span>{t('sectionDxf.invertLabel')}</span>
                </button>
              </Show>
            </div>

            <Show
              when={props.section.face && resolvedFace()}
              fallback={
                <div
                  style={{
                    padding: '6px 8px',
                    background: 'rgba(15, 23, 42, 0.5)',
                    'border-radius': '4px',
                    'font-size': '11px',
                    color: 'var(--text-muted)'
                  }}
                >
                  {t('sectionDxf.faceHint')}
                </div>
              }
            >
              <>
                <div
                  class="dxf-face-summary tabular-nums"
                  style={{
                    padding: '6px 8px',
                    background: 'rgba(15, 23, 42, 0.5)',
                    'border-radius': '4px',
                    'font-size': '11px',
                    'font-family': 'var(--font-mono)',
                    color: '#cbd5e1',
                    'line-height': 1.4
                  }}
                >
                  <div>
                    {t('sectionDxf.faceOrigin', {
                      x: formatFixed(resolvedFace()!.origin[0], 2),
                      y: formatFixed(resolvedFace()!.origin[1], 2),
                      z: formatFixed(resolvedFace()!.origin[2], 2)
                    })}
                  </div>
                  <div>
                    {t('sectionDxf.faceNormal', {
                      x: formatFixed(resolvedFace()!.normal[0], 3),
                      y: formatFixed(resolvedFace()!.normal[1], 3),
                      z: formatFixed(resolvedFace()!.normal[2], 3)
                    })}
                  </div>
                </div>
                <div>
                  <div style={{ display: 'flex', 'justify-content': 'space-between', 'margin-bottom': '4px' }}>
                    <label style={{ 'font-size': '11px', color: 'var(--text-muted)', 'font-weight': 600 }}>
                      {t('sectionDxf.faceOffsetLabel')}
                    </label>
                    <span class="tabular-nums" style={{ 'font-family': 'var(--font-mono)', color: 'var(--accent)' }}>
                      {formatLength(props.section.face!.offset, 2)}
                    </span>
                  </div>
                  <input
                    type="number"
                    step="0.1"
                    class="select dxf-face-offset"
                    style={{ width: '100%' }}
                    value={props.section.face!.offset}
                    onInput={(e) => {
                      const nextOffset = parseFloat(e.currentTarget.value);
                      props.onChangeSection({
                        ...props.section,
                        mode: 'face',
                        face: {
                          ...props.section.face!,
                          offset: Number.isFinite(nextOffset) ? nextOffset : 0
                        }
                      });
                    }}
                    onChange={(e) => {
                      const nextOffset = parseFloat(e.currentTarget.value);
                      props.onChangeSection({
                        ...props.section,
                        mode: 'face',
                        face: {
                          ...props.section.face!,
                          offset: Number.isFinite(nextOffset) ? nextOffset : 0
                        }
                      });
                    }}
                  />
                </div>
              </>
            </Show>
          </div>
        }
      >
        <div style={{ 'margin-bottom': '8px' }}>
          <div style={{ display: 'flex', 'justify-content': 'space-between', 'margin-bottom': '4px' }}>
            <label style={{ 'font-size': '11px', color: 'var(--text-muted)', 'font-weight': 600 }}>
              {cutPreset() === 'plan' ? t('sectionDxf.cutElevationTopLabel') : t('sectionDxf.cutPositionLabel')}
            </label>
            <span class="tabular-nums" style={{ 'font-family': 'var(--font-mono)', color: 'var(--accent)' }}>
              {formatLength(position(), 2)}
            </span>
          </div>
          <input
            type="number"
            step="0.1"
            class="select"
            style={{ width: '100%' }}
            value={position()}
            onInput={(e) => setPosition(parseFloat(e.currentTarget.value) || 0)}
            onChange={(e) => setPosition(parseFloat(e.currentTarget.value) || 0)}
          />
          <Show when={cutPreset() === 'plan'}>
            <div style={{ display: 'flex', gap: '6px', 'margin-top': '6px' }}>
              <select
                class="select dxf-top-storey"
                style={{ flex: 1 }}
                value=""
                disabled={storeys().length === 0}
                onChange={(e) => {
                  const storey = storeys()[Number(e.currentTarget.value)];
                  if (storey) setPosition(Number((storey.level + CUT_ABOVE_FLOOR).toFixed(3)));
                }}
              >
                <option value="">{storeys().length ? t('sectionDxf.cutAtStoreyPlaceholder') : t('sectionDxf.noStoreys')}</option>
                <For each={storeys()}>
                  {(storey, i) => (
                    <option value={i()}>
                      {t('sectionDxf.storeyPlusOffset', {
                        name: storey.name,
                        offset: formatLength(CUT_ABOVE_FLOOR, 2)
                      })}
                    </option>
                  )}
                </For>
              </select>
              <button
                type="button"
                class={`btn btn-secondary dxf-pick-top ${props.pickingHeight === 'top' ? 'active' : ''}`}
                title={t('sectionDxf.pickTopTitle')}
                disabled={props.models.length === 0}
                onClick={() => props.onPickHeight?.(props.pickingHeight === 'top' ? null : 'top')}
              >
                <MousePointerClick size={14} />
              </button>
            </div>
          </Show>
        </div>
      </Show>
      </Show>

      <Show when={cutPreset() === 'plan'}>
        <div style={{ 'margin-bottom': '8px' }}>
          <label style={{ display: 'block', 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '4px', 'font-weight': 600 }}>
            {t('sectionDxf.bottomLabel')}
          </label>
          <select
            class="select dxf-bottom-mode"
            style={{ width: '100%' }}
            value={bottomMode()}
            onChange={(e) => setBottomMode(e.currentTarget.value as BottomMode)}
          >
            <option value="storey">{t('sectionDxf.bottomStorey')}</option>
            <option value="height">{t('sectionDxf.bottomHeight')}</option>
            <option value="none">{t('sectionDxf.bottomNone')}</option>
          </select>
          <Show when={bottomMode() === 'height'}>
            <div style={{ display: 'flex', gap: '6px', 'margin-top': '6px' }}>
              <input
                type="number"
                step="0.1"
                placeholder={t('sectionDxf.bottomPlaceholder')}
                class="select dxf-bottom"
                style={{ flex: 1, 'min-width': 0 }}
                value={bottomStr()}
                onInput={(e) => setBottomStr(e.currentTarget.value)}
                onChange={(e) => setBottomStr(e.currentTarget.value)}
              />
              <select
                class="select dxf-bottom-storey"
                style={{ flex: 1, 'min-width': 0 }}
                value=""
                disabled={storeys().length === 0}
                onChange={(e) => {
                  const storey = storeys()[Number(e.currentTarget.value)];
                  if (storey) setBottomStr(storey.level.toFixed(3));
                }}
              >
                <option value="">{storeys().length ? t('sectionDxf.storeyPlaceholder') : t('sectionDxf.noStoreys')}</option>
                <For each={storeys()}>
                  {(storey, i) => (
                    <option value={i()}>
                      {t('sectionDxf.storeyWithLevel', {
                        name: storey.name,
                        level: formatLength(storey.level, 2)
                      })}
                    </option>
                  )}
                </For>
              </select>
              <button
                type="button"
                class={`btn btn-secondary dxf-pick-bottom ${props.pickingHeight === 'bottom' ? 'active' : ''}`}
                title={t('sectionDxf.pickBottomTitle')}
                disabled={props.models.length === 0}
                onClick={() => props.onPickHeight?.(props.pickingHeight === 'bottom' ? null : 'bottom')}
              >
                <MousePointerClick size={14} />
              </button>
            </div>
          </Show>
          <div class="dxf-range-summary" style={{ 'font-size': '11px', color: range().error ? '#f87171' : 'var(--text-muted)', 'margin-top': '6px' }}>
            {range().error
              ? range().error
              : range().bottom === null
                ? t('sectionDxf.rangeUnlimited')
                : t('sectionDxf.rangeBand', {
                    top: formatLength(position(), 2),
                    bottom: formatLength(range().bottom!, 2),
                    depth: formatLength(range().depth ?? 0, 2),
                    suffix: range().storey
                      ? t('sectionDxf.rangeStoreySuffix', { name: range().storey!.name })
                      : bottomMode() === 'storey'
                        ? t('sectionDxf.rangeNoStoreySuffix')
                        : ''
                  })}
          </div>
          <button
            type="button"
            class="btn btn-secondary dxf-show-range"
            style={{ width: '100%', 'justify-content': 'center', 'margin-top': '6px', 'font-size': '11px' }}
            disabled={!!range().error || !props.models.some((m) => m.bounds)}
            onClick={showRangeIn3d}
          >
            {t('sectionDxf.showRange3d')}
          </button>
        </div>
      </Show>

      <Show when={cutPreset() !== 'plan'}>
        <div style={{ 'margin-bottom': '12px' }}>
          <label style={{ display: 'block', 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '4px', 'font-weight': 600 }}>
            {t('sectionDxf.depthLabel')}
          </label>
          <select
            class="select dxf-depth-mode"
            style={{ width: '100%', 'margin-bottom': depthMode() === 'custom' ? '6px' : 0 }}
            value={depthMode()}
            onChange={(e) => setDepthMode(e.currentTarget.value as DepthMode)}
          >
            <option value="auto">{t('sectionDxf.depthAuto')}</option>
            <option value="none">{t('sectionDxf.depthNone')}</option>
            <option value="custom">{t('sectionDxf.depthCustom')}</option>
          </select>
          <Show when={depthMode() === 'custom'}>
            <input
              type="number"
              step="0.1"
              min="0"
              placeholder={t('sectionDxf.depthPlaceholder')}
              class="select dxf-depth"
              style={{ width: '100%' }}
              value={depthStr()}
              onInput={(e) => setDepthStr(e.currentTarget.value)}
              onChange={(e) => setDepthStr(e.currentTarget.value)}
            />
          </Show>
        </div>
      </Show>

      <div style={{ 'margin-bottom': '8px', display: 'flex', 'flex-direction': 'column', gap: '5px' }}>
        <label style={{ display: 'flex', 'align-items': 'center', gap: '8px', cursor: 'pointer', color: '#cbd5e1' }}>
          <input
            type="checkbox"
            checked={includeHidden()}
            onChange={(e) => setIncludeHidden(e.currentTarget.checked)}
          />
          <span>{t('sectionDxf.includeHidden')}</span>
        </label>
        <label style={{ display: 'flex', 'align-items': 'center', gap: '8px', cursor: 'pointer', color: '#cbd5e1' }}>
          <input
            type="checkbox"
            checked={includeHatching()}
            onChange={(e) => setIncludeHatching(e.currentTarget.checked)}
          />
          <span>{t('sectionDxf.includeHatching')}</span>
        </label>
        <div class="dxf-colour-by" title={t('sectionDxf.colourByTitle')}>
          <label style={{ display: 'block', 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '4px', 'font-weight': 600 }}>
            {t('sectionDxf.colourByLabel')}
          </label>
          <select
            class="select"
            data-testid="dxf-colour-mode"
            style={{ width: '100%' }}
            value={colourMode()}
            onChange={(e) => {
              setColourChosen(true);
              setColourMode(e.currentTarget.value as ColorByMode);
            }}
          >
            <option value="none">{t('colorBy.modeNone')}</option>
            <option value="class">{t('colorBy.modeClass')}</option>
            <option value="storey">{t('colorBy.modeStorey')}</option>
            <option value="material">{t('colorBy.modeMaterial')}</option>
            <option value="property">{t('colorBy.modeProperty')}</option>
          </select>
          <Show when={colourMode() === 'property'}>
            <input
              type="text"
              class="select"
              data-testid="dxf-colour-prop"
              list="dxf-colour-prop-suggestions"
              style={{ width: '100%', 'margin-top': '6px' }}
              value={colourProp()}
              placeholder={t('colorBy.propertyPlaceholder')}
              onInput={(e) => {
                setColourChosen(true);
                setColourProp(e.currentTarget.value);
              }}
            />
            <datalist id="dxf-colour-prop-suggestions">
              <For each={props.availableColorProps ?? []}>{(prop) => <option value={prop} />}</For>
            </datalist>
          </Show>
        </div>
        <Show when={cutPreset() === 'plan'}>
          <div style={{ display: 'flex', gap: '10px', 'flex-wrap': 'wrap' }}>
            <label
              title={t('sectionDxf.includeSpaceLabelsTitle')}
              style={{ display: 'flex', 'align-items': 'center', gap: '6px', cursor: 'pointer', color: '#cbd5e1' }}
            >
              <input
                type="checkbox"
                class="dxf-space-labels"
                checked={includeSpaceLabels()}
                onChange={(e) => setIncludeSpaceLabels(e.currentTarget.checked)}
              />
              <span>{t('sectionDxf.includeSpaceLabels')}</span>
            </label>
            <label
              title={t('sectionDxf.includeDimensionsTitle')}
              style={{ display: 'flex', 'align-items': 'center', gap: '6px', cursor: 'pointer', color: '#cbd5e1' }}
            >
              <input
                type="checkbox"
                class="dxf-dimensions"
                checked={includeDimensions()}
                onChange={(e) => setIncludeDimensions(e.currentTarget.checked)}
              />
              <span>{t('sectionDxf.includeDimensions')}</span>
            </label>
          </div>
        </Show>
      </div>

      <button
        class="btn btn-primary dxf-generate-btn"
        style={{ width: '100%', 'justify-content': 'center', padding: '7px 8px' }}
        disabled={
          isGenerating() ||
          (cutPreset() === 'alignment'
            ? !activeAlignmentEntry() || (alignMode() === 'cross-section' && props.models.length === 0)
            : props.models.length === 0 || (cutPreset() === 'face' && !resolvedFace()))
        }
        onClick={() => void handleGenerate()}
      >
        <Show when={isGenerating()} fallback={<Scissors size={15} />}>
          <RefreshCw size={15} class="spin" />
        </Show>
        <span>{isGenerating() ? t('sectionDxf.generating') : t('sectionDxf.generate')}</span>
      </button>

      <Show when={statusMessage()}>
        <div
          style={{
            'margin-top': '6px',
            padding: '6px 8px',
            background: 'rgba(15, 23, 42, 0.5)',
            'border-radius': '4px',
            'font-size': '11px',
            color: 'var(--text-muted)',
            display: 'flex',
            'align-items': 'center',
            gap: '6px'
          }}
        >
          <CheckCircle size={13} color="var(--accent-text)" />
          <span>{statusMessage()}</span>
        </div>
      </Show>

      <Show when={previewSvg()}>
        {(svg) => (
          <div style={{ 'margin-top': '8px' }}>
            <div style={{ 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '6px', 'font-weight': 600 }}>
              {t('sectionDxf.previewHeading')}
            </div>
            <div
              class="drawing-preview"
              style={{
                width: '100%',
                height: '180px',
                'background-color': '#ffffff',
                border: '1px solid var(--border-default)',
                'border-radius': '6px',
                overflow: 'hidden',
                display: 'flex',
                'align-items': 'center',
                'justify-content': 'center',
                padding: '6px'
              }}
              innerHTML={widenForPreview(svg())}
            />

            <div style={{ display: 'flex', gap: '8px', 'margin-top': '10px' }}>
              <button
                class="btn btn-secondary"
                style={{ flex: 1, 'justify-content': 'center' }}
                onClick={() => void handleExport('dxf')}
              >
                <Download size={14} />
                <span>{t('sectionDxf.exportDxf')}</span>
              </button>
              <button
                class="btn btn-secondary"
                style={{ flex: 1, 'justify-content': 'center' }}
                onClick={() => void handleExport('svg')}
              >
                <FileCode size={14} />
                <span>{t('sectionDxf.exportSvg')}</span>
              </button>
            </div>

            <div
              style={{
                'margin-top': '10px',
                padding: '8px',
                background: 'rgba(15, 23, 42, 0.45)',
                'border-radius': '6px',
                border: '1px solid var(--border-default)'
              }}
            >
              <div style={{ 'font-size': '11px', color: 'var(--text-muted)', 'margin-bottom': '6px', 'font-weight': 600 }}>
                {t('sectionDxf.pdfHeading')}
              </div>
              <div style={{ display: 'flex', gap: '6px', 'margin-bottom': '8px' }}>
                <select
                  class="select dxf-pdf-scale"
                  aria-label={t('sectionDxf.pdfScaleLabel')}
                  style={{ flex: 1 }}
                  value={pdfScale()}
                  onChange={(e) => setPdfScale(Number(e.currentTarget.value) as PdfScale)}
                >
                  <For each={PDF_SCALES}>
                    {(scale) => (
                      <option value={scale}>
                        {(pdfScaleFits()?.get(scale)?.fits ?? true)
                          ? t('sectionDxf.pdfScaleOption', { scale })
                          : t('sectionDxf.pdfScaleOptionNoFit', { scale })}
                      </option>
                    )}
                  </For>
                </select>
                <select
                  class="select dxf-pdf-paper"
                  aria-label={t('sectionDxf.pdfPaperLabel')}
                  style={{ flex: 1 }}
                  value={pdfPaper()}
                  onChange={(e) => setPdfPaper(e.currentTarget.value as PdfPaper)}
                >
                  <For each={PDF_PAPERS}>
                    {(paper) => (
                      <option value={paper}>
                        {t('sectionDxf.pdfPaperOption', { paper })}
                      </option>
                    )}
                  </For>
                </select>
              </div>
              <Show when={currentPdfFit() && !currentPdfFit()!.fits}>
                <div
                  class="dxf-pdf-overflow-warning"
                  style={{
                    'margin-bottom': '8px',
                    padding: '6px 8px',
                    background: 'rgba(245, 158, 11, 0.14)',
                    border: '1px solid rgba(245, 158, 11, 0.45)',
                    'border-radius': '4px',
                    'font-size': '11px',
                    color: '#fcd34d',
                    'line-height': 1.35
                  }}
                >
                  {t('sectionDxf.pdfOverflowWarning', {
                    scale: pdfScale(),
                    paper: pdfPaper(),
                    drawW: Math.round(currentPdfFit()!.drawingWidthMm),
                    drawH: Math.round(currentPdfFit()!.drawingHeightMm),
                    frameW: Math.round(currentPdfFit()!.printableWidthMm),
                    frameH: Math.round(currentPdfFit()!.printableHeightMm),
                    hint:
                      pdfPaper() === 'A4'
                        ? t('sectionDxf.pdfOverflowSuggestPaper')
                        : pdfScale() !== 200
                          ? t('sectionDxf.pdfOverflowSuggestScale')
                          : ''
                  })}
                </div>
              </Show>
              <button
                type="button"
                class="btn btn-secondary dxf-export-pdf-btn"
                style={{ width: '100%', 'justify-content': 'center' }}
                onClick={() => void handleExportPdf()}
              >
                <FileText size={14} />
                <span>{t('sectionDxf.exportPdf')}</span>
              </button>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
};
