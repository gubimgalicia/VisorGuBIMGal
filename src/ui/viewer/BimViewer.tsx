import { createEffect, createSignal, For, onCleanup, onMount, Show, type Component, type JSX } from 'solid-js';
import { RefreshCw, Box, Compass, Eye, UploadCloud, Activity, Maximize2, Footprints, Frame } from '../components/icons';
import { PerfMonitor } from '../components/PerfMonitor';
import { ViewCube } from '../components/ViewCube';
import type { ElementRef } from '../../domain/models/ModelRecord';
import type {
  CameraPose,
  CameraProjection,
  NavigationMode,
  RendererEventHandlers,
  RendererPort
} from '../../domain/kernel/RendererPort';
import { t } from '../i18n';

interface BimViewerProps {
  renderer: RendererPort;
  onOpenFile: (file: File) => void;
  onOpenFiles?: (files: readonly File[]) => void;
  onOpenLandXmlFiles?: (files: readonly File[]) => void;
  onSelectElement: (ref: ElementRef | null) => void;
  onHoverElement?: (ref: ElementRef | null) => void;
  onInitError?: (message: string | null) => void;
  hasSelection?: boolean;
  onZoomToSelection?: () => void;
  onPoint?: RendererEventHandlers['onPoint'];
  onPointerMove?: RendererEventHandlers['onPointerMove'];
  onFrame?: RendererEventHandlers['onFrame'];
  statusText: string;
  isWorking: boolean;
  children?: JSX.Element;
  storeys?: ReadonlyArray<{ name: string; level: number }>;
  walkStorey?: number | null;
  onWalkStorey?: (index: number | null) => void;
}

export const BimViewer: Component<BimViewerProps> = (props) => {
  let canvasRef: HTMLCanvasElement | undefined;
  const [isDragOver, setIsDragOver] = createSignal(false);
  const [initError, setInitError] = createSignal<string | null>(null);
  const [showPerfMonitor, setShowPerfMonitor] = createSignal(false);
  const [cameraPose, setCameraPose] = createSignal<CameraPose | null>(props.renderer.getCameraPose());
  const [projection, setProjection] = createSignal<CameraProjection>(props.renderer.getProjection());
  const [navMode, setNavMode] = createSignal<NavigationMode>(props.renderer.getNavigationMode());
  // C17: edges and outlines over the opaque geometry, on by default (Nick, 2026-11-20).
  const [edges, setEdges] = createSignal<boolean>(props.renderer.getEdges());
  // C25: antialiasing, on by default; the button turns it off on GPUs it slows down.
  const [antialias, setAntialias] = createSignal<boolean>(props.renderer.getAntialias());

  const handleFrame = () => {
    const renderer = props.renderer;
    setCameraPose(renderer.getCameraPose());
    setProjection(renderer.getProjection());
    setNavMode(renderer.getNavigationMode());
    // Fitting, a view preset or a saved view release the storey: the menu follows.
    if ((props.walkStorey ?? null) !== null && renderer.getEyeLock() === null) {
      props.onWalkStorey?.(null);
    }
    props.onFrame?.();
  };

  createEffect(() => {
    props.renderer.setHandlers({
      onSelect: (ref) => props.onSelectElement(ref),
      onHover: (ref) => props.onHoverElement?.(ref),
      onPoint: props.onPoint,
      onPointerMove: props.onPointerMove,
      onFrame: handleFrame
    });
  });

  onMount(() => {
    if (!canvasRef) return;
    const renderer = props.renderer;
    renderer
      .initialize(canvasRef)
      .then(() => {
        setInitError(null);
        setCameraPose(renderer.getCameraPose());
        setProjection(renderer.getProjection());
        setNavMode(renderer.getNavigationMode());
        props.onInitError?.(null);
      })
      .catch((err) => {
        console.error('Error initializing renderer:', err);
        const msg = err instanceof Error ? err.message : t('viewer.initWebGpuError');
        setInitError(msg);
        props.onInitError?.(msg);
      });

    onCleanup(() => {
      renderer.destroy();
    });
  });

  const handleToggleProjection = () => {
    const next: CameraProjection = projection() === 'perspective' ? 'orthographic' : 'perspective';
    props.renderer.setProjection(next);
    setProjection(next);
  };

  const handleToggleEdges = () => {
    const next = !edges();
    props.renderer.setEdges(next);
    setEdges(next);
  };

  const handleToggleAntialias = () => {
    const next = !antialias();
    props.renderer.setAntialias(next);
    setAntialias(next);
  };

  const handleToggleNavMode = () => {
    const next: NavigationMode = navMode() === 'orbit' ? 'first-person' : 'orbit';
    if (next === 'orbit' && (props.walkStorey ?? null) !== null) props.onWalkStorey?.(null);
    props.renderer.setNavigationMode(next);
    setNavMode(next);
  };

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    const allFiles = Array.from(e.dataTransfer?.files ?? []);
    const ifcFiles = allFiles.filter((f) => f.name.toLowerCase().endsWith('.ifc'));
    const xmlFiles = allFiles.filter((f) => {
      const lower = f.name.toLowerCase();
      return lower.endsWith('.xml') || lower.endsWith('.landxml');
    });
    if (xmlFiles.length > 0) {
      props.onOpenLandXmlFiles?.(xmlFiles);
    }
    if (ifcFiles.length === 0) return;
    if (props.onOpenFiles) {
      props.onOpenFiles(ifcFiles);
    } else {
      props.onOpenFile(ifcFiles[0]);
    }
  };

  return (
    <div
      class="canvas-container"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <canvas ref={canvasRef} class="bim-viewport" tabIndex={0} />
      {props.children}

      {/* Floating viewport controls */}
      <div class="viewport-overlay-toolbar">
        <button
          class="btn btn-ghost btn-icon"
          onClick={() => props.renderer.setViewPreset('iso')}
          title={t('viewer.presetIsoTitle')}
        >
          <Box size={15} />
        </button>
        <button
          class="btn btn-ghost btn-icon"
          onClick={() => props.renderer.setViewPreset('top')}
          title={t('viewer.presetTopTitle')}
        >
          <Compass size={15} />
        </button>
        <button
          class="btn btn-ghost btn-icon"
          onClick={() => props.renderer.setViewPreset('front')}
          title={t('viewer.presetFrontTitle')}
        >
          <Eye size={15} />
        </button>
        <div style={{ width: '1px', height: '16px', background: 'rgba(255,255,255,0.1)' }} />
        <button
          class="btn btn-ghost btn-icon"
          onClick={() => props.renderer.fitToView()}
          title={t('viewer.fitTitle')}
        >
          <RefreshCw size={14} />
        </button>
        <button
          class="btn btn-ghost btn-icon nav-zoom-sel-btn"
          disabled={!(props.hasSelection ?? false)}
          onClick={() => props.onZoomToSelection?.()}
          title={t('viewer.zoomSelectionTitle')}
        >
          <Maximize2 size={14} />
        </button>
        <div style={{ width: '1px', height: '16px', background: 'rgba(255,255,255,0.1)' }} />
        <button
          class={`btn btn-ghost nav-proj-btn ${projection() === 'orthographic' ? 'active' : ''}`}
          aria-pressed={projection() === 'orthographic'}
          onClick={handleToggleProjection}
          title={t('viewer.toggleProjectionTitle')}
          style={{ 'font-size': '11px', padding: '4px 8px', height: '26px' }}
        >
          {projection() === 'orthographic' ? t('common.orthoShort') : t('common.perspShort')}
        </button>
        <button
          class={`btn btn-ghost btn-icon nav-edges-btn ${edges() ? 'active' : ''}`}
          aria-pressed={edges()}
          aria-label={t('viewer.edgesLabel')}
          onClick={handleToggleEdges}
          title={t('viewer.edgesTitle')}
        >
          <Frame size={14} />
        </button>
        <button
          class={`btn btn-ghost nav-aa-btn ${antialias() ? 'active' : ''}`}
          aria-pressed={antialias()}
          aria-label={t('viewer.antialiasLabel')}
          onClick={handleToggleAntialias}
          title={t('viewer.antialiasTitle')}
          style={{ 'font-size': '11px', padding: '4px 8px', height: '26px' }}
        >
          {t('viewer.antialiasShort')}
        </button>
        <Show when={(props.storeys?.length ?? 0) > 0 && props.onWalkStorey}>
          <select
            class="nav-storey-select"
            value={props.walkStorey === null || props.walkStorey === undefined ? '' : String(props.walkStorey)}
            onChange={(e) =>
              props.onWalkStorey?.(e.currentTarget.value === '' ? null : Number(e.currentTarget.value))
            }
            title={t('viewer.storeyTitle')}
            style={{ 'font-size': '11px', height: '26px', 'max-width': '110px' }}
          >
            <option value="">{t('viewer.storeyFree')}</option>
            <For each={props.storeys ?? []}>
              {(storey, index) => <option value={String(index())}>{storey.name}</option>}
            </For>
          </select>
        </Show>
        <button
          class={`btn btn-ghost nav-fp-btn ${navMode() === 'first-person' ? 'active' : ''}`}
          aria-pressed={navMode() === 'first-person'}
          onClick={handleToggleNavMode}
          title={t('viewer.toggleNavModeTitle')}
          style={{ 'font-size': '11px', padding: '4px 8px', height: '26px', gap: '4px', 'white-space': 'nowrap' }}
        >
          <Footprints size={13} />
          <span>{navMode() === 'first-person' ? t('viewer.navFirstPerson') : t('viewer.navOrbit')}</span>
        </button>
        <div style={{ width: '1px', height: '16px', background: 'rgba(255,255,255,0.1)' }} />
        <button
          class={`btn btn-ghost btn-icon perf-toggle-btn ${showPerfMonitor() ? 'active' : ''}`}
          aria-pressed={showPerfMonitor()}
          onClick={() => setShowPerfMonitor((prev) => !prev)}
          title={t('viewer.perfMonitorTitle')}
        >
          <Activity size={14} />
        </button>
      </div>

      <ViewCube
        pose={cameraPose()}
        onSelectPreset={(preset) => props.renderer.setViewPreset(preset)}
      />

      <Show when={showPerfMonitor()}>
        <PerfMonitor renderer={props.renderer} />
      </Show>

      {/* Status pill with aria-live (A1) */}
      <Show when={props.statusText || props.isWorking}>
        <div
          role="status"
          aria-live="polite"
          data-testid="status-pill"
          style={{
            position: 'absolute',
            top: '52px',
            left: '12px',
            background: 'rgba(15, 23, 42, 0.85)',
            'backdrop-filter': 'blur(8px)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            padding: '5px 10px',
            'border-radius': '6px',
            'font-size': '11px',
            color: 'var(--text-primary)',
            display: 'flex',
            'align-items': 'center',
            gap: '6px',
            'box-shadow': '0 4px 12px rgba(0,0,0,0.3)',
            'z-index': 10,
            'max-width': '280px',
            overflow: 'hidden',
            'text-overflow': 'ellipsis',
            'white-space': 'nowrap'
          }}
        >
          <Show when={props.isWorking}>
            <RefreshCw size={12} class="spin" color="var(--accent-text)" />
          </Show>
          <span>{props.statusText}</span>
        </div>
      </Show>

      {/* Drag & Drop Overlay */}
      <Show when={isDragOver()}>
        <div class="dropzone-overlay">
          <UploadCloud size={48} color="var(--accent-text)" style={{ 'margin-bottom': '12px' }} />
          <h3 style={{ 'font-size': '18px', 'font-weight': 600, color: 'white' }}>
            {t('viewer.dropTitle')}
          </h3>
          <p style={{ 'font-size': '13px', color: 'var(--text-muted)', 'margin-top': '4px' }}>
            {t('viewer.dropSubtitle')}
          </p>
        </div>
      </Show>

      {/* Init Error Banner */}
      <Show when={initError()}>
        <div
          role="alert"
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            background: 'rgba(15, 23, 42, 0.95)',
            border: '1px solid #ef4444',
            padding: '20px',
            'border-radius': '8px',
            color: '#f8fafc',
            'max-width': '420px',
            'text-align': 'center',
            'z-index': 30
          }}
        >
          <h4 style={{ color: '#ef4444', 'margin-bottom': '8px', 'font-weight': 600 }}>
            {t('viewer.initErrorTitle')}
          </h4>
          <p style={{ 'font-size': '12px', color: '#cbd5e1' }}>{initError()}</p>
        </div>
      </Show>
    </div>
  );
};
