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
import type { DrawingCut, DrawingOptions } from '../../domain/drawings/DrawingTypes';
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
}

type BottomMode = 'storey' | 'height' | 'none';
const CUT_ABOVE_FLOOR = 1.2;
type DepthMode = 'auto' | 'none' | 'custom';
type CutPreset = 'plan' | 'section-x' | 'section-y' | 'face';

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
  const [depthStr, setDepthStr] = createSignal<string>('');
  const [depthMode, setDepthMode] = createSignal<DepthMode>('auto');
  const [bottomMode, setBottomMode] = createSignal<BottomMode>('storey');
  const [bottomStr, setBottomStr] = createSignal<string>('');
  const [includeHidden, setIncludeHidden] = createSignal<boolean>(true);
  const [includeHatching, setIncludeHatching] = createSignal<boolean>(true);
  const [includeSpaceLabels, setIncludeSpaceLabels] = createSignal<boolean>(false);
  const [includeDimensions, setIncludeDimensions] = createSignal<boolean>(false);
  const [pdfScale, setPdfScale] = createSignal<PdfScale>(100);
  const [pdfPaper, setPdfPaper] = createSignal<PdfPaper>('A4');
  const [isGenerating, setIsGenerating] = createSignal<boolean>(false);
  const [statusMessage, setStatusMessage] = createSignal<string>('');
  const [previewSvg, setPreviewSvg] = createSignal<string | null>(null);
  const [currentDrawing, setCurrentDrawing] = createSignal<GeneratedDrawing | null>(null);
  const [drawingModelIds, setDrawingModelIds] = createSignal<ModelId[]>([]);
  const [drawingFirstModelFileName, setDrawingFirstModelFileName] = createSignal<string | null>(null);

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
      if (mode === 'face' && face) {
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

  const handleGenerate = async () => {
    const visibleIds = props.models.filter((m) => m.visible).map((m) => m.id);
    const modelIds = visibleIds.length > 0 ? visibleIds : props.models.map((m) => m.id);
    if (modelIds.length === 0) {
      alert(t('sectionDxf.alertNoMeshes'));
      return;
    }

    setIsGenerating(true);
    setStatusMessage(t('sectionDxf.statusComputing'));
    const started = performance.now();

    let generated: GeneratedDrawing | null = null;
    try {
      const preset = cutPreset();
      const curRange = range();
      const parsedDepth = depthStr().trim() !== '' ? parseFloat(depthStr()) : undefined;
      const typed = parsedDepth !== undefined && !Number.isNaN(parsedDepth) ? parsedDepth : undefined;
      if (preset === 'plan' && curRange.error) {
        setStatusMessage(curRange.error);
        setIsGenerating(false);
        return;
      }
      const depth = preset === 'plan' ? curRange.depth : depthMode() === 'custom' ? typed : undefined;

      let cut: DrawingCut;
      if (preset === 'face') {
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
        </select>
      </div>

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
        disabled={isGenerating() || props.models.length === 0 || (cutPreset() === 'face' && !resolvedFace())}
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
