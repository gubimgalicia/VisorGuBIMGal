import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import { titleOf } from '../../../domain/cost/budgetRows';
import { leavesOf } from '../../../domain/cost/costLinks';
import {
  decodeDxf,
  parseDxfPlan,
  type ParsedDxfPlan,
  type PlanBounds,
  type PlanLayer,
  type PlanPoint,
  type PlanVectorEntity
} from '../../../domain/cost/dxfPlanReader';
import { roundTo } from '../../../domain/cost/measurement';
import {
  imageOnCanvas,
  inspectDwgBytes,
  parsePdfPlan,
  type ParsedPdfPage,
  type ParsedPdfPlan
} from '../../../domain/cost/pdfPlanReader';
import {
  keepPlanOf,
  calibrateScale,
  findNearestSnap,
  hitTestPlanEntity,
  pdfRatioScale,
  planApplyToBudget,
  planMeasurementBaseValue,
  planMeasurementTotal,
  polygonArea,
  polylineLength,
  type PlanMeasureKind,
  type PlanMeasurement,
  type PlanScale
} from '../../../domain/cost/planMeasure';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf } from '../../../domain/cost/types';
import { getIntlLocale, t } from '../../i18n';
import {
  AlertTriangle,
  Check,
  Focus,
  Ruler,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut
} from '../icons';
import type { BudgetPanelStore } from './budgetBridge';
import { formatEditable, formatMoney, formatPlain, parseAmount } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './PlanMeasureDialog.module.css';

type ToolMode = 'calibrate' | 'length' | 'area' | 'count' | 'entity' | 'pan';

interface LoadedPlan {
  name: string;
  format: 'dxf' | 'pdf' | 'image';
  /** True for DXF & PDF (Y grows upwards); false for raster images (Y grows downwards). */
  yUp: boolean;
  bounds: PlanBounds;
  entities: readonly PlanVectorEntity[];
  dxf?: ParsedDxfPlan;
  pdf?: ParsedPdfPlan;
  pdfPageIndex?: number;
  /** Decoded raster image (for image files). */
  imageBitmap?: HTMLImageElement;
  /** Decoded embedded PDF images for the active page. */
  pdfImageCanvases?: Array<{ x: number; y: number; width: number; height: number; canvas: HTMLCanvasElement }>;
}

const PDF_SCALES = [20, 50, 100, 200, 250, 500, 1000] as const;

const MEASURE_COLORS: Record<PlanMeasureKind, string> = {
  length: '#38bdf8',
  area: '#22c55e',
  count: '#f59e0b'
};

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('imageLoadFailed'));
    img.src = url;
  });
}

async function decodePdfPageImages(page: ParsedPdfPage): Promise<LoadedPlan['pdfImageCanvases']> {
  const out: NonNullable<LoadedPlan['pdfImageCanvases']> = [];
  for (const img of page.images) {
    const placed = imageOnCanvas(img);
    const canvas = document.createElement('canvas');
    canvas.width = placed.width;
    canvas.height = placed.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    let url: string | null = null;
    try {
      let source: CanvasImageSource;
      if (img.format === 'rgba') {
        const pixels = document.createElement('canvas');
        pixels.width = img.pixelWidth;
        pixels.height = img.pixelHeight;
        const clamped = new Uint8ClampedArray(img.bytes.length);
        clamped.set(img.bytes);
        pixels.getContext('2d')?.putImageData(new ImageData(clamped, img.pixelWidth, img.pixelHeight), 0, 0);
        source = pixels;
      } else {
        const copy = new Uint8Array(img.bytes.byteLength);
        copy.set(img.bytes);
        url = URL.createObjectURL(new Blob([copy], { type: 'image/jpeg' }));
        source = await loadHtmlImage(url);
      }
      ctx.setTransform(...placed.transform);
      ctx.drawImage(source, 0, 0, img.pixelWidth, img.pixelHeight);
      out.push({ x: img.x, y: img.y, width: img.width, height: img.height, canvas });
    } catch {
      // Ignore broken embedded JPEG
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
  return out;
}

/**
 * Interactive 2D plan takeoff dialog (A10): measures lengths, areas and counts on DXF, PDF or raster images
 * (with explicit DWG version detection & guidance) and pushes measurements into budget `MeasurementLine`s
 * in a single undo step via `store.edit`.
 */
export const PlanMeasureDialog: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  selectedItemId?: string | null;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;
  let fileInputRef!: HTMLInputElement;
  let canvasRef: HTMLCanvasElement | undefined;
  let canvasWrapRef: HTMLDivElement | undefined;

  const leafItems = createMemo(() =>
    leavesOf(props.read.budget.root).filter((it) => !props.read.amounts.percentItems.has(it.id))
  );

  const initialTargetId = () => {
    const sel = props.selectedItemId;
    if (sel && leafItems().some((it) => it.id === sel)) return sel;
    return leafItems()[0]?.id ?? '';
  };

  const [targetItemId, setTargetItemId] = createSignal<string>(initialTargetId());
  const [plan, setPlan] = createSignal<LoadedPlan | null>(null);
  const [scale, setScale] = createSignal<PlanScale>({ metersPerUnit: null, source: 'uncalibrated' });
  const [tool, setTool] = createSignal<ToolMode>('length');
  const [snapEnabled, setSnapEnabled] = createSignal(true);
  const [visibleLayers, setVisibleLayers] = createSignal<ReadonlySet<string> | null>(null);
  const [measurements, setMeasurements] = createSignal<PlanMeasurement[]>([]);

  // Active in-progress drawing
  const [draftPoints, setDraftPoints] = createSignal<PlanPoint[]>([]);
  const [calPoints, setCalPoints] = createSignal<PlanPoint[]>([]);
  const [calDistText, setCalDistText] = createSignal('5');
  const [cursorPlan, setCursorPlan] = createSignal<PlanPoint | null>(null);
  const [snapPoint, setSnapPoint] = createSignal<PlanPoint | null>(null);
  const [hoverEntity, setHoverEntity] = createSignal<PlanVectorEntity | null>(null);

  // Camera (pan/zoom in plan coordinates)
  const [zoom, setZoom] = createSignal(1);
  const [center, setCenter] = createSignal<PlanPoint>({ x: 0, y: 0 });
  const [panning, setPanning] = createSignal(false);
  let panStart: { sx: number; sy: number; cx: number; cy: number } | null = null;
  let nextMeasureId = 1;

  const [banner, setBanner] = createSignal<{ kind: 'info' | 'warn' | 'error'; text: string } | null>(null);
  let activeImageUrl: string | null = null;

  onCleanup(() => {
    if (activeImageUrl) URL.revokeObjectURL(activeImageUrl);
  });

  // Keep targetItemId valid when budget changes
  createEffect(() => {
    const items = leafItems();
    if (!items.some((i) => i.id === targetItemId())) {
      setTargetItemId(items[0]?.id ?? '');
    }
  });

  const fitView = (loaded: LoadedPlan | null = plan()) => {
    if (!loaded || !canvasWrapRef) return;
    const rect = canvasWrapRef.getBoundingClientRect();
    const w = Math.max(100, rect.width);
    const h = Math.max(100, rect.height);
    const bw = Math.max(1e-6, loaded.bounds.maxX - loaded.bounds.minX);
    const bh = Math.max(1e-6, loaded.bounds.maxY - loaded.bounds.minY);
    const pad = 0.88;
    const z = Math.min((w * pad) / bw, (h * pad) / bh);
    setZoom(Number.isFinite(z) && z > 0 ? z : 1);
    setCenter({
      x: (loaded.bounds.minX + loaded.bounds.maxX) * 0.5,
      y: (loaded.bounds.minY + loaded.bounds.maxY) * 0.5
    });
  };

  const planToScreen = (pt: PlanPoint, w: number, h: number, yUp: boolean, z: number, c: PlanPoint): PlanPoint => ({
    x: w * 0.5 + (pt.x - c.x) * z,
    y: yUp ? h * 0.5 - (pt.y - c.y) * z : h * 0.5 + (pt.y - c.y) * z
  });

  const screenToPlan = (sx: number, sy: number): PlanPoint | null => {
    const p = plan();
    if (!p || !canvasRef) return null;
    const rect = canvasRef.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    const z = zoom();
    const c = center();
    return {
      x: c.x + (sx - w * 0.5) / z,
      y: p.yUp ? c.y - (sy - h * 0.5) / z : c.y + (sy - h * 0.5) / z
    };
  };

  const commitDraft = () => {
    const pts = draftPoints();
    const mode = tool();
    if (mode === 'length' && pts.length >= 2) {
      const id = `m-${nextMeasureId++}`;
      setMeasurements((prev) => [
        ...prev,
        {
          id,
          kind: 'length',
          label: t('costTools.planMeasure.defaultLengthLabel', { n: prev.length + 1 }),
          targetItemId: targetItemId(),
          points: [...pts],
          sign: 1,
          multiplier: 1
        }
      ]);
      setDraftPoints([]);
    } else if (mode === 'area' && pts.length >= 3) {
      const id = `m-${nextMeasureId++}`;
      setMeasurements((prev) => [
        ...prev,
        {
          id,
          kind: 'area',
          label: t('costTools.planMeasure.defaultAreaLabel', { n: prev.length + 1 }),
          targetItemId: targetItemId(),
          points: [...pts],
          sign: 1,
          multiplier: 1
        }
      ]);
      setDraftPoints([]);
    } else if (mode === 'count' && pts.length >= 1) {
      const id = `m-${nextMeasureId++}`;
      setMeasurements((prev) => [
        ...prev,
        {
          id,
          kind: 'count',
          label: t('costTools.planMeasure.defaultCountLabel', { n: prev.length + 1 }),
          targetItemId: targetItemId(),
          points: [...pts],
          sign: 1,
          multiplier: 1
        }
      ]);
      setDraftPoints([]);
    }
  };

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
    dialogRef?.focus();

    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') return keepFocusInside(event, dialogRef);
      const isInput =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (draftPoints().length > 0) {
          setDraftPoints([]);
        } else if (calPoints().length > 0) {
          setCalPoints([]);
        } else {
          props.onClose();
        }
      } else if (!isInput && event.key === 'Enter' && draftPoints().length > 0) {
        event.preventDefault();
        commitDraft();
      } else if (!isInput && event.key === 'Backspace' && draftPoints().length > 0) {
        event.preventDefault();
        setDraftPoints((prev) => prev.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onWindowKeyDown, true));

    const ro = new ResizeObserver(() => redraw());
    if (canvasWrapRef) ro.observe(canvasWrapRef);
    onCleanup(() => ro.disconnect());
  });

  /** Before another plan, or another page, takes its place. */
  const leavePlan = () => {
    const old = plan();
    if (old) setMeasurements((prev) => keepPlanOf(prev, scale(), old.name));
  };

  const openPdfPage = async (name: string, pdf: ParsedPdfPlan, pageIndex: number) => {
    const page = pdf.pages[pageIndex];
    if (!page) return;
    const pdfImageCanvases = await decodePdfPageImages(page);
    const loaded: LoadedPlan = {
      name,
      format: 'pdf',
      yUp: true,
      bounds: page.bounds,
      entities: page.entities,
      pdf,
      pdfPageIndex: pageIndex,
      pdfImageCanvases
    };
    leavePlan();
    setPlan(loaded);
    setVisibleLayers(null);
    setDraftPoints([]);
    setCalPoints([]);
    if (scale().source !== 'calibrated') {
      setScale(pdfRatioScale(scale().pdfScaleDenominator ?? 100));
    }
    if (page.warnings.includes('unreadableStream')) {
      setBanner({ kind: 'warn', text: t('costTools.planMeasure.warnPdfUnreadable') });
    } else if (page.warnings.includes('unsupportedImageCodec')) {
      setBanner({ kind: 'warn', text: t('costTools.planMeasure.warnPdfCodec') });
    } else if (page.entities.length === 0 && (pdfImageCanvases?.length ?? 0) === 0) {
      setBanner({ kind: 'warn', text: t('costTools.planMeasure.warnPdfEmptyPage') });
    } else {
      setBanner({ kind: 'info', text: t('costTools.planMeasure.checkPdfScale') });
    }
    requestAnimationFrame(() => fitView(loaded));
  };

  const handleOpenFile = async (file: File) => {
    setBanner(null);
    setDraftPoints([]);
    setCalPoints([]);
    const lower = file.name.toLowerCase();

    try {
      if (lower.endsWith('.dwg')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const info = inspectDwgBytes(bytes);
        if (info.isAsciiDxf) {
          const text = new TextDecoder('utf-8').decode(bytes);
          loadDxfText(file.name, text);
          return;
        }
        setBanner({
          kind: 'warn',
          text: info.isBinaryDwg
            ? t('costTools.planMeasure.warnDwgBinary', { version: info.versionLabel || info.versionCode })
            : t('costTools.planMeasure.errorUnsupportedFile')
        });
        return;
      }

      if (lower.endsWith('.dxf')) {
        loadDxfText(file.name, decodeDxf(new Uint8Array(await file.arrayBuffer())));
        return;
      }

      if (lower.endsWith('.pdf')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const parsed = await parsePdfPlan(bytes);
        if (parsed.encrypted) {
          setBanner({ kind: 'error', text: t('costTools.planMeasure.errorPdfEncrypted') });
          return;
        }
        if (parsed.pages.length === 0) {
          setBanner({ kind: 'error', text: t('costTools.planMeasure.errorPdfUnreadable') });
          return;
        }
        leavePlan();
        setScale(pdfRatioScale(100));
        await openPdfPage(file.name, parsed, 0);
        return;
      }

      // Raster or SVG image
      if (activeImageUrl) URL.revokeObjectURL(activeImageUrl);
      activeImageUrl = URL.createObjectURL(file);
      const img = await loadHtmlImage(activeImageUrl);
      const w = img.naturalWidth || img.width || 800;
      const h = img.naturalHeight || img.height || 600;
      const loaded: LoadedPlan = {
        name: file.name,
        format: 'image',
        yUp: false,
        bounds: { minX: 0, minY: 0, maxX: w, maxY: h },
        entities: [],
        imageBitmap: img
      };
      leavePlan();
      setPlan(loaded);
      setVisibleLayers(null);
      setScale({ metersPerUnit: null, source: 'uncalibrated' });
      setTool('calibrate');
      setBanner({ kind: 'info', text: t('costTools.planMeasure.calibrateImageHint') });
      requestAnimationFrame(() => fitView(loaded));
    } catch {
      setBanner({ kind: 'error', text: t('costTools.planMeasure.errorReadFile') });
    }
  };

  const loadDxfText = (name: string, text: string) => {
    const parsed = parseDxfPlan(text);
    const notes = [
      parsed.entities.length === 0 && t('costTools.planMeasure.warnDxfEmpty'),
      parsed.warnings.includes('missing') && t('costTools.planMeasure.warnDxfMissing', { kinds: parsed.missingKinds.join(', ') }),
      parsed.warnings.includes('paperSpace') && t('costTools.planMeasure.warnDxfPaperSpace'),
      parsed.metersPerUnit === null && t('costTools.planMeasure.warnDxfUnitless')
    ].filter((note): note is string => typeof note === 'string');
    const isSerious = parsed.entities.length === 0 || parsed.warnings.includes('missing');
    const loaded: LoadedPlan = {
      name,
      format: 'dxf',
      yUp: true,
      bounds: parsed.bounds,
      entities: parsed.entities,
      dxf: parsed
    };
    leavePlan();
    setPlan(loaded);
    setVisibleLayers(new Set(parsed.layers.map((l) => l.name)));
    if (parsed.metersPerUnit !== null) {
      setScale({ metersPerUnit: parsed.metersPerUnit, source: 'dxf-units' });
    } else {
      setScale({ metersPerUnit: 1, source: 'dxf-units' });
    }
    if (notes.length > 0) setBanner({ kind: isSerious ? 'warn' : 'info', text: notes.join(' ') });
    setTool('entity');
    requestAnimationFrame(() => fitView(loaded));
  };

  const applyCalibration = () => {
    const pts = calPoints();
    if (pts.length !== 2) return;
    const dist = parseAmount(calDistText(), getIntlLocale());
    if (dist === null || dist <= 0) {
      setBanner({ kind: 'error', text: t('costTools.planMeasure.errorBadScale') });
      return;
    }
    const next = calibrateScale(pts[0], pts[1], dist);
    if (!next) {
      setBanner({ kind: 'error', text: t('costTools.planMeasure.errorBadScale') });
      return;
    }
    setScale(next);
    setCalPoints([]);
    setTool('length');
    setBanner({
      kind: 'info',
      text: t('costTools.planMeasure.calibratedNotice', { meters: formatPlain(dist) })
    });
  };

  const toggleLayer = (name: string) => {
    setVisibleLayers((prev) => {
      const base = prev ? new Set(prev) : new Set(plan()?.dxf?.layers.map((l) => l.name) ?? []);
      if (!base.delete(name)) base.add(name);
      return base;
    });
  };

  // Canvas drawing
  const redraw = () => {
    const canvas = canvasRef;
    const wrap = canvasWrapRef;
    const loaded = plan();
    if (!canvas || !wrap) return;
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = loaded?.format === 'pdf' ? '#1e293b' : '#0f172a';
    ctx.fillRect(0, 0, w, h);

    if (!loaded) return;

    const z = zoom();
    const c = center();
    const yUp = loaded.yUp;
    const toS = (pt: PlanPoint) => planToScreen(pt, w, h, yUp, z, c);

    // Paper background for PDF
    if (loaded.format === 'pdf') {
      const p0 = toS({ x: loaded.bounds.minX, y: loaded.bounds.maxY });
      const p1 = toS({ x: loaded.bounds.maxX, y: loaded.bounds.minY });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
      for (const img of loaded.pdfImageCanvases ?? []) {
        const tl = toS({ x: img.x, y: img.y + img.height });
        const br = toS({ x: img.x + img.width, y: img.y });
        ctx.drawImage(img.canvas, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
      }
    }

    // Raster image background
    if (loaded.format === 'image' && loaded.imageBitmap) {
      const tl = toS({ x: 0, y: 0 });
      const br = toS({ x: loaded.bounds.maxX, y: loaded.bounds.maxY });
      ctx.drawImage(loaded.imageBitmap, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    }

    // Vector entities (DXF / PDF)
    const layers = visibleLayers();
    ctx.lineWidth = 1.25;
    for (const ent of loaded.entities) {
      if (layers && !layers.has(ent.layer)) continue;
      if (ent.points.length < 2) continue;
      const isHover = hoverEntity()?.id === ent.id;
      ctx.strokeStyle = isHover ? '#facc15' : (ent.color ?? (loaded.format === 'pdf' ? '#1e293b' : '#cbd5e1'));
      ctx.lineWidth = isHover ? 2.8 : 1.2;
      ctx.beginPath();
      const first = toS(ent.points[0]);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < ent.points.length; i++) {
        const sp = toS(ent.points[i]);
        ctx.lineTo(sp.x, sp.y);
      }
      if (ent.closed) ctx.closePath();
      ctx.stroke();
    }

    // DXF text labels (subtle)
    if (loaded.dxf && loaded.dxf.texts.length > 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '11px sans-serif';
      for (const txt of loaded.dxf.texts) {
        if (layers && !layers.has(txt.layer)) continue;
        const sp = toS({ x: txt.x, y: txt.y });
        if (sp.x >= -100 && sp.x <= w + 100 && sp.y >= -40 && sp.y <= h + 40) {
          ctx.fillText(txt.text, sp.x, sp.y);
        }
      }
    }

    // Saved measurements overlay
    for (const m of measurements()) {
      if (m.from) continue;
      const col = m.sign < 0 ? '#ef4444' : MEASURE_COLORS[m.kind];
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      if (m.kind === 'count') {
        m.points.forEach((pt, idx) => {
          const sp = toS(pt);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0f172a';
          ctx.font = 'bold 10px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(idx + 1), sp.x, sp.y);
          ctx.fillStyle = col;
        });
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
      } else if (m.points.length >= 2) {
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        const s0 = toS(m.points[0]);
        ctx.moveTo(s0.x, s0.y);
        for (let i = 1; i < m.points.length; i++) {
          const si = toS(m.points[i]);
          ctx.lineTo(si.x, si.y);
        }
        if (m.kind === 'area') {
          ctx.closePath();
          ctx.save();
          ctx.globalAlpha = 0.22;
          ctx.fill();
          ctx.restore();
        }
        ctx.stroke();
      }
    }

    // Calibration line
    const cPts = calPoints();
    if (cPts.length > 0) {
      ctx.strokeStyle = '#f97316';
      ctx.fillStyle = '#f97316';
      ctx.lineWidth = 2.4;
      const p0 = toS(cPts[0]);
      ctx.beginPath();
      ctx.arc(p0.x, p0.y, 5, 0, Math.PI * 2);
      ctx.fill();
      const target = cPts[1] ?? snapPoint() ?? cursorPlan();
      if (target) {
        const p1 = toS(target);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p1.x, p1.y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Active draft drawing
    const dPts = draftPoints();
    const cur = snapPoint() ?? cursorPlan();
    if (dPts.length > 0) {
      const mode = tool();
      const col = mode === 'area' ? '#4ade80' : mode === 'count' ? '#fbbf24' : '#38bdf8';
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      if (mode === 'count') {
        dPts.forEach((pt, idx) => {
          const sp = toS(pt);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0f172a';
          ctx.font = 'bold 10px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(idx + 1), sp.x, sp.y);
          ctx.fillStyle = col;
        });
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
      } else {
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        const s0 = toS(dPts[0]);
        ctx.moveTo(s0.x, s0.y);
        for (let i = 1; i < dPts.length; i++) {
          const si = toS(dPts[i]);
          ctx.lineTo(si.x, si.y);
        }
        if (cur) {
          const sc = toS(cur);
          ctx.lineTo(sc.x, sc.y);
        }
        if (mode === 'area' && dPts.length >= 2) {
          ctx.closePath();
          ctx.save();
          ctx.globalAlpha = 0.16;
          ctx.fill();
          ctx.restore();
        }
        ctx.stroke();
        for (const pt of dPts) {
          const sp = toS(pt);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Snap indicator
    const spPt = snapPoint();
    if (spPt) {
      const s = toS(spPt);
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1.8;
      ctx.strokeRect(s.x - 5, s.y - 5, 10, 10);
    }
  };

  createEffect(() => {
    // Track reactive dependencies to trigger redraw
    plan();
    zoom();
    center();
    visibleLayers();
    measurements();
    draftPoints();
    calPoints();
    cursorPlan();
    snapPoint();
    hoverEntity();
    tool();
    redraw();
  });

  const handlePointerMove = (e: PointerEvent) => {
    const loaded = plan();
    if (!loaded || !canvasRef) return;
    const rect = canvasRef.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (panning() && panStart) {
      const dx = sx - panStart.sx;
      const dy = sy - panStart.sy;
      setCenter({
        x: panStart.cx - dx / zoom(),
        y: loaded.yUp ? panStart.cy + dy / zoom() : panStart.cy - dy / zoom()
      });
      return;
    }

    const pt = screenToPlan(sx, sy);
    if (!pt) return;
    setCursorPlan(pt);

    const tolPlan = 10 / Math.max(1e-6, zoom());
    if (tool() === 'entity' && loaded.entities.length > 0) {
      setHoverEntity(hitTestPlanEntity(pt, loaded.entities, visibleLayers(), tolPlan));
      setSnapPoint(null);
    } else {
      setHoverEntity(null);
      if (snapEnabled() && loaded.entities.length > 0 && tool() !== 'pan') {
        const snap = findNearestSnap(pt, loaded.entities, visibleLayers(), tolPlan);
        setSnapPoint(snap?.point ?? null);
      } else {
        setSnapPoint(null);
      }
    }
  };

  const handlePointerDown = (e: PointerEvent) => {
    const loaded = plan();
    if (!loaded || !canvasRef) return;
    const rect = canvasRef.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (e.button === 1 || tool() === 'pan') {
      e.preventDefault();
      setPanning(true);
      panStart = { sx, sy, cx: center().x, cy: center().y };
      canvasRef.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;

    const rawPt = screenToPlan(sx, sy);
    if (!rawPt) return;
    const pt = snapPoint() ?? rawPt;

    if (tool() === 'calibrate') {
      setCalPoints((prev) => (prev.length >= 2 ? [pt] : [...prev, pt]));
      return;
    }

    if (tool() === 'entity') {
      const tolPlan = 10 / Math.max(1e-6, zoom());
      const ent = hitTestPlanEntity(rawPt, loaded.entities, visibleLayers(), tolPlan);
      if (!ent) return;
      const isArea = ent.closed && ent.area > 0;
      const id = `m-${nextMeasureId++}`;
      setMeasurements((prev) => [
        ...prev,
        {
          id,
          kind: isArea ? 'area' : 'length',
          label: `${ent.layer} (${ent.kind})`,
          targetItemId: targetItemId(),
          points: [...ent.points],
          sign: 1,
          multiplier: 1,
          entityRawValue: isArea ? ent.area : ent.length
        }
      ]);
      return;
    }

    setDraftPoints((prev) => [...prev, pt]);
  };

  const handlePointerUp = (e: PointerEvent) => {
    if (panning()) {
      setPanning(false);
      panStart = null;
      try { canvasRef?.releasePointerCapture(e.pointerId); } catch {}
    }
  };

  const handleWheel = (e: WheelEvent) => {
    const loaded = plan();
    if (!loaded || !canvasRef) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const rect = canvasRef.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const before = screenToPlan(sx, sy);
    const nextZ = Math.max(1e-4, Math.min(1e5, zoom() * factor));
    setZoom(nextZ);
    if (before) {
      const w = rect.width;
      const h = rect.height;
      setCenter({
        x: before.x - (sx - w * 0.5) / nextZ,
        y: loaded.yUp ? before.y + (sy - h * 0.5) / nextZ : before.y - (sy - h * 0.5) / nextZ
      });
    }
  };

  const updateMeasurement = (id: string, patch: Partial<PlanMeasurement>) => {
    setMeasurements((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  const removeMeasurement = (id: string) => {
    setMeasurements((prev) => prev.filter((m) => m.id !== id));
  };

  const applyPreview = createMemo(() => {
    const list = measurements();
    if (list.length === 0) return null;
    return planApplyToBudget(props.read, list, scale(), plan()?.name ?? '');
  });

  const handleApply = () => {
    const preview = applyPreview();
    if (!preview) return;
    const refusal = props.store.edit(preview.change);
    if (refusal) {
      setBanner({
        kind: 'error',
        text: t('costTools.banks.copyError', { reason: t(`cost.edit.no.${refusal}`) })
      });
      return;
    }
    const count = preview.items.reduce((s, it) => s + it.addedLines, 0);
    setMeasurements([]);
    setBanner({
      kind: 'info',
      text: t('costTools.planMeasure.appliedNotice', {
        lines: count,
        items: preview.items.length
      })
    });
  };

  const formatMeasurementValue = (m: PlanMeasurement): string => {
    const val = planMeasurementTotal(m, scale());
    if (val === null) return t('costTools.planMeasure.needsScale');
    const dec = Math.abs(props.read.budget.decimals.lineQuantity);
    const numStr = formatPlain(roundTo(val, dec));
    if (m.kind === 'count') return `${numStr} u`;
    const base = planMeasurementBaseValue(m, scale());
    const hasMult = Math.abs(m.multiplier - 1) > 1e-9;
    if (hasMult && base !== null) return numStr;
    return m.kind === 'area' ? `${numStr} m²` : `${numStr} m`;
  };

  const draftLiveText = createMemo(() => {
    const pts = draftPoints();
    const cur = snapPoint() ?? cursorPlan();
    const previewPts = cur ? [...pts, cur] : pts;
    const mode = tool();
    const sc = scale();
    if (mode === 'count') return `${pts.length} u`;
    if (sc.metersPerUnit === null) return t('costTools.planMeasure.needsScale');
    if (mode === 'length') {
      const len = polylineLength(previewPts) * sc.metersPerUnit;
      return `${formatPlain(roundTo(len, 2))} m`;
    }
    if (mode === 'area') {
      const area = polygonArea(previewPts) * sc.metersPerUnit * sc.metersPerUnit;
      return `${formatPlain(roundTo(area, 2))} m²`;
    }
    return '';
  });

  const scaleLabel = createMemo(() => {
    const s = scale();
    if (s.metersPerUnit === null) return t('costTools.planMeasure.scaleUncalibrated');
    if (s.source === 'pdf-ratio' && s.pdfScaleDenominator) {
      return `1:${s.pdfScaleDenominator}`;
    }
    return t('costTools.planMeasure.scaleReady', { value: formatPlain(roundTo(s.metersPerUnit, 5)) });
  });

  const dxfLayers = createMemo<readonly PlanLayer[]>(() => plan()?.dxf?.layers ?? []);

  return (
    <div
      class={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.planMeasure.dialogTitle')}
        tabIndex={-1}
        data-testid="plan-measure-dialog"
        onKeyDown={(e) => {
          if (e.key !== 'Escape') e.stopPropagation();
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".dxf,.dwg,.pdf,.png,.jpg,.jpeg,.webp,.svg,.bmp"
          hidden
          data-testid="plan-measure-file"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) void handleOpenFile(file);
          }}
        />

        {/* Header */}
        <div class={styles.header}>
          <h2 class={styles.title}>
            <Ruler size={15} />
            <span>{t('costTools.planMeasure.dialogTitle')}</span>
          </h2>
          <Show when={plan()}>
            {(p) => (
              <span class={styles.planName} title={p().name} data-testid="plan-measure-filename">
                {p().name}
              </span>
            )}
          </Show>
          <div class={styles.headerActions}>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-testid="plan-measure-open-file"
              onClick={() => fileInputRef.click()}
            >
              <Upload size={12} />
              <span>{t('costTools.planMeasure.openFileBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              data-testid="plan-measure-close"
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Tool bar */}
        <Show when={plan()}>
          {(loaded) => (
            <div class={styles.toolbar}>
              <div class={styles.toolGroup} role="group" aria-label={t('costTools.planMeasure.toolsLabel')}>
                <button
                  type="button"
                  class={`btn btn-xs ${tool() === 'calibrate' ? 'btn-primary' : 'btn-secondary'}`}
                  data-testid="plan-tool-calibrate"
                  onClick={() => { setDraftPoints([]); setCalPoints([]); setTool('calibrate'); }}
                >
                  {t('costTools.planMeasure.toolCalibrate')}
                </button>
                <button
                  type="button"
                  class={`btn btn-xs ${tool() === 'length' ? 'btn-primary' : 'btn-secondary'}`}
                  data-testid="plan-tool-length"
                  onClick={() => { setDraftPoints([]); setCalPoints([]); setTool('length'); }}
                >
                  {t('costTools.planMeasure.toolLength')}
                </button>
                <button
                  type="button"
                  class={`btn btn-xs ${tool() === 'area' ? 'btn-primary' : 'btn-secondary'}`}
                  data-testid="plan-tool-area"
                  onClick={() => { setDraftPoints([]); setCalPoints([]); setTool('area'); }}
                >
                  {t('costTools.planMeasure.toolArea')}
                </button>
                <button
                  type="button"
                  class={`btn btn-xs ${tool() === 'count' ? 'btn-primary' : 'btn-secondary'}`}
                  data-testid="plan-tool-count"
                  onClick={() => { setDraftPoints([]); setCalPoints([]); setTool('count'); }}
                >
                  {t('costTools.planMeasure.toolCount')}
                </button>
                <Show when={loaded().entities.length > 0}>
                  <button
                    type="button"
                    class={`btn btn-xs ${tool() === 'entity' ? 'btn-primary' : 'btn-secondary'}`}
                    data-testid="plan-tool-entity"
                    onClick={() => { setDraftPoints([]); setCalPoints([]); setTool('entity'); }}
                  >
                    {t('costTools.planMeasure.toolEntity')}
                  </button>
                </Show>
                <button
                  type="button"
                  class={`btn btn-xs ${tool() === 'pan' ? 'btn-primary' : 'btn-secondary'}`}
                  data-testid="plan-tool-pan"
                  onClick={() => setTool('pan')}
                >
                  {t('costTools.planMeasure.toolPan')}
                </button>
              </div>

              <span class={styles.sep} />

              <Show when={loaded().entities.length > 0}>
                <label style={{ display: 'inline-flex', 'align-items': 'center', gap: '4px' }}>
                  <input
                    type="checkbox"
                    checked={snapEnabled()}
                    onChange={(e) => setSnapEnabled(e.currentTarget.checked)}
                  />
                  <span>{t('costTools.planMeasure.snapLabel')}</span>
                </label>
              </Show>

              <Show when={loaded().format === 'pdf' && loaded().pdf}>
                {(pdf) => (
                  <>
                    <Show when={pdf().pages.length > 1}>
                      <select
                        class="select"
                        aria-label={t('costTools.planMeasure.pdfPageLabel')}
                        data-testid="plan-pdf-page"
                        value={loaded().pdfPageIndex ?? 0}
                        onChange={(e) => void openPdfPage(loaded().name, pdf(), Number(e.currentTarget.value))}
                      >
                        <For each={pdf().pages}>
                          {(pg, idx) => (
                            <option value={idx()}>
                              {t('costTools.planMeasure.pdfPageOption', { n: pg.pageNumber, total: pdf().pages.length })}
                            </option>
                          )}
                        </For>
                      </select>
                    </Show>
                    <select
                      class="select"
                      aria-label={t('costTools.planMeasure.pdfScaleLabel')}
                      data-testid="plan-pdf-scale"
                      value={scale().pdfScaleDenominator ?? 100}
                      onChange={(e) => setScale(pdfRatioScale(Number(e.currentTarget.value)))}
                    >
                      <For each={PDF_SCALES}>
                        {(denom) => <option value={denom}>{`1:${denom}`}</option>}
                      </For>
                    </select>
                  </>
                )}
              </Show>

              <span
                class={`${styles.scaleBadge} ${scale().metersPerUnit === null ? styles.scaleMissing : ''}`}
                data-testid="plan-scale-badge"
              >
                {scaleLabel()}
              </span>

              <div class={styles.toolGroup} style={{ 'margin-left': 'auto' }}>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  aria-label={t('costTools.planMeasure.zoomIn')}
                  title={t('costTools.planMeasure.zoomIn')}
                  onClick={() => setZoom((z) => Math.min(1e5, z * 1.25))}
                >
                  <ZoomIn size={12} />
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  aria-label={t('costTools.planMeasure.zoomOut')}
                  title={t('costTools.planMeasure.zoomOut')}
                  onClick={() => setZoom((z) => Math.max(1e-4, z / 1.25))}
                >
                  <ZoomOut size={12} />
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  aria-label={t('costTools.planMeasure.fitView')}
                  title={t('costTools.planMeasure.fitView')}
                  onClick={() => fitView()}
                >
                  <Focus size={12} />
                </button>
              </div>
            </div>
          )}
        </Show>

        {/* Banners */}
        <Show when={banner()}>
          {(b) => (
            <div class={styles.banners}>
              <div
                class={
                  b().kind === 'error'
                    ? styles.errorBanner
                    : b().kind === 'warn'
                      ? styles.warnBanner
                      : styles.infoBanner
                }
                role={b().kind === 'error' || b().kind === 'warn' ? 'alert' : 'status'}
                data-testid="plan-measure-banner"
              >
                <Show when={b().kind !== 'info'}>
                  <AlertTriangle size={14} />
                </Show>
                <span>{b().text}</span>
              </div>
            </div>
          )}
        </Show>

        {/* Body */}
        <div class={styles.body}>
          {/* Canvas viewport */}
          <div ref={canvasWrapRef} class={styles.canvasWrap}>
            <Show
              when={plan()}
              fallback={
                <div class={styles.emptyCanvas} data-testid="plan-measure-empty">
                  <Ruler size={32} />
                  <p style={{ margin: 0 }}>{t('costTools.planMeasure.emptyIntro')}</p>
                  <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    onClick={() => fileInputRef.click()}
                  >
                    <Upload size={14} />
                    <span>{t('costTools.planMeasure.openFileBtn')}</span>
                  </button>
                </div>
              }
            >
              <canvas
                ref={canvasRef}
                class={`${styles.canvas} ${tool() === 'pan' ? styles.canvasPan : ''} ${panning() ? styles.canvasPanning : ''}`}
                data-testid="plan-measure-canvas"
                onPointerMove={handlePointerMove}
                onPointerDown={handlePointerDown}
                onPointerUp={handlePointerUp}
                onDblClick={() => commitDraft()}
                onWheel={handleWheel}
              />

              {/* Active draft status bar */}
              <Show when={draftPoints().length > 0}>
                <div class={styles.draftBar} data-testid="plan-draft-bar">
                  <span>{t('costTools.planMeasure.draftLive', { value: draftLiveText() })}</span>
                  <button
                    type="button"
                    class="btn btn-primary btn-xs"
                    disabled={
                      (tool() === 'length' && draftPoints().length < 2) ||
                      (tool() === 'area' && draftPoints().length < 3)
                    }
                    data-testid="plan-draft-finish"
                    onClick={commitDraft}
                  >
                    <Check size={12} />
                    <span>{t('costTools.planMeasure.finishBtn')}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    onClick={() => setDraftPoints([])}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </Show>

              {/* Calibration bar */}
              <Show when={tool() === 'calibrate'}>
                <div class={styles.calibrateBar} data-testid="plan-calibrate-bar">
                  <span>
                    {calPoints().length < 2
                      ? t('costTools.planMeasure.calibratePickHint', { count: calPoints().length })
                      : t('costTools.planMeasure.calibrateEnterHint')}
                  </span>
                  <Show when={calPoints().length === 2}>
                    <input
                      type="text"
                      inputmode="decimal"
                      class="input"
                      style={{ width: '80px' }}
                      aria-label={t('costTools.planMeasure.calibrateDistLabel')}
                      data-testid="plan-calibrate-input"
                      value={calDistText()}
                      onInput={(e) => setCalDistText(e.currentTarget.value)}
                    />
                    <span>m</span>
                    <button
                      type="button"
                      class="btn btn-primary btn-xs"
                      data-testid="plan-calibrate-apply"
                      onClick={applyCalibration}
                    >
                      {t('costTools.planMeasure.calibrateApplyBtn')}
                    </button>
                  </Show>
                </div>
              </Show>
            </Show>
          </div>

          {/* Right sidebar */}
          <aside class={styles.sidebar}>
            <div class={styles.sideSection}>
              <h3 class={styles.sectionHeading}>{t('costTools.planMeasure.targetItemHeading')}</h3>
              <select
                class="select"
                aria-label={t('costTools.planMeasure.targetItemHeading')}
                data-testid="plan-target-item"
                value={targetItemId()}
                onChange={(e) => setTargetItemId(e.currentTarget.value)}
              >
                <For each={leafItems()}>
                  {(it) => {
                    const c = conceptOf(props.read.budget, it.concept);
                    return (
                      <option value={it.id} selected={it.id === targetItemId()}>
                        {`${it.code} (${c?.unit ?? ''}) — ${titleOf(props.read.budget, it.concept)}`}
                      </option>
                    );
                  }}
                </For>
              </select>
            </div>

            <Show when={dxfLayers().length > 1}>
              <div class={styles.sideSection}>
                <h3 class={styles.sectionHeading}>{t('costTools.planMeasure.layersHeading')}</h3>
                <div class={styles.layersList} data-testid="plan-layers-list">
                  <For each={dxfLayers()}>
                    {(layer) => (
                      <label class={styles.layerChip}>
                        <input
                          type="checkbox"
                          checked={visibleLayers()?.has(layer.name) ?? true}
                          onChange={() => toggleLayer(layer.name)}
                        />
                        <span class={styles.layerDot} style={{ background: layer.color }} />
                        <span>{layer.name}</span>
                      </label>
                    )}
                  </For>
                </div>
              </div>
            </Show>

            <div class={styles.listWrap} data-testid="plan-measure-list">
              <h3 class={styles.sectionHeading}>
                {t('costTools.planMeasure.measurementsHeading', { count: measurements().length })}
              </h3>
              <Show
                when={measurements().length > 0}
                fallback={<p class={styles.emptyList}>{t('costTools.planMeasure.emptyList')}</p>}
              >
                <For each={measurements()}>
                  {(m) => (
                    <div class={styles.measureCard} data-testid={`plan-measure-row-${m.kind}`}>
                      <div class={styles.measureTop}>
                        <span class={styles.kindPill}>{t(`costTools.planMeasure.kind_${m.kind}`)}</span>
                        <input
                          type="text"
                          class={`input ${styles.labelInput}`}
                          aria-label={t('cost.colComment')}
                          value={m.label}
                          onInput={(e) => updateMeasurement(m.id, { label: e.currentTarget.value })}
                        />
                        <button
                          type="button"
                          class="btn btn-ghost btn-xs"
                          aria-label={t('costTools.planMeasure.removeBtn')}
                          title={t('costTools.planMeasure.removeBtn')}
                          onClick={() => removeMeasurement(m.id)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                      <div class={styles.measureBottom}>
                        <button
                          type="button"
                          class="btn btn-secondary btn-xs"
                          title={t('costTools.planMeasure.signToggleTitle')}
                          onClick={() => updateMeasurement(m.id, { sign: m.sign === 1 ? -1 : 1 })}
                        >
                          {m.sign === 1 ? '+' : '−'}
                        </button>
                        <label style={{ display: 'inline-flex', 'align-items': 'center', gap: '3px' }}>
                          <span>×</span>
                          <input
                            type="text"
                            inputmode="decimal"
                            class={`input ${styles.multInput}`}
                            aria-label={t('costTools.planMeasure.multiplierLabel')}
                            title={t('costTools.planMeasure.multiplierTitle')}
                            value={formatEditable(m.multiplier)}
                            onChange={(e) => {
                              const n = parseAmount(e.currentTarget.value, getIntlLocale());
                              if (n !== null && n > 0) updateMeasurement(m.id, { multiplier: n });
                              else e.currentTarget.value = formatEditable(m.multiplier);
                            }}
                          />
                        </label>
                        <span class={styles.measureVal} data-testid="plan-measure-row-value">
                          {formatMeasurementValue(m)}
                        </span>
                      </div>
                      <select
                        class={`select ${styles.measureTarget}`}
                        aria-label={t('costTools.planMeasure.targetItemHeading')}
                        value={m.targetItemId}
                        onChange={(e) => updateMeasurement(m.id, { targetItemId: e.currentTarget.value })}
                      >
                        <For each={leafItems()}>
                          {(it) => (
                            <option value={it.id} selected={it.id === m.targetItemId}>
                              {`${it.code} — ${titleOf(props.read.budget, it.concept)}`}
                            </option>
                          )}
                        </For>
                      </select>
                    </div>
                  )}
                </For>
              </Show>
            </div>
          </aside>
        </div>

        {/* Footer */}
        <div class={styles.footer}>
          <div class={styles.previewSummary} data-testid="plan-measure-preview">
            <Show
              when={applyPreview()}
              fallback={<span>{t('costTools.planMeasure.previewEmpty')}</span>}
            >
              {(pv) => (
                <>
                  <span>
                    {t('costTools.planMeasure.previewPem', {
                      before: formatMoney(pv().beforePem, props.read.budget),
                      after: formatMoney(pv().afterPem, props.read.budget),
                      delta:
                        (pv().pemDelta >= 0 ? '+' : '−') +
                        formatMoney(Math.abs(pv().pemDelta), props.read.budget)
                    })}
                  </span>
                  <Show when={pv().items.some((it) => it.replacedManualQuantity)}>
                    <span style={{ color: 'var(--warning, #d97706)' }}>
                      {t('costTools.planMeasure.warnManualReplaced')}
                    </span>
                  </Show>
                </>
              )}
            </Show>
          </div>
          <div class={styles.footerActions}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              onClick={() => props.onClose()}
            >
              {t('common.close')}
            </button>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              disabled={!applyPreview()}
              data-testid="plan-measure-apply"
              onClick={handleApply}
            >
              <Check size={12} />
              <span>{t('costTools.planMeasure.applyBtn')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
