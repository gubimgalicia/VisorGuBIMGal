import { createEffect, createSignal, For, onCleanup, onMount, Show, type Component, type JSX } from 'solid-js';
import { RefreshCw, Upload, UploadCloud, Activity, Maximize2, Footprints, Frame, Settings2, Sparkles } from '../components/icons';
import { PerfMonitor } from '../components/PerfMonitor';
import { ViewCube } from '../components/ViewCube';
import { dismissable } from '../components/dismissable';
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
  /** View settings, kept by the workspace store so they are remembered between sessions. */
  edges: boolean;
  antialias: boolean;
  onChangeEdges: (on: boolean) => void;
  onChangeAntialias: (on: boolean) => void;
  /** Nothing loaded yet: the viewport shows how to open a model instead of an empty canvas. */
  isEmpty?: boolean;
  onRequestOpenIfc?: () => void;
  onRequestOpenLandXml?: () => void;
}

/** One labelled on/off row in the view settings popover. */
const SettingSwitch: Component<{
  class: string;
  on: boolean;
  icon: JSX.Element;
  label: string;
  hint: string;
  onToggle: () => void;
}> = (props) => (
  <button
    type="button"
    class={`view-settings-item ${props.class} ${props.on ? 'active' : ''}`}
    aria-pressed={props.on}
    onClick={() => props.onToggle()}
  >
    <span class="view-settings-icon">{props.icon}</span>
    <span class="view-settings-text">
      <span class="view-settings-label">{props.label}</span>
      <span class="view-settings-hint">{props.hint}</span>
    </span>
    <span class="view-settings-switch" aria-hidden="true" />
  </button>
);

export const BimViewer: Component<BimViewerProps> = (props) => {
  let canvasRef: HTMLCanvasElement | undefined;
  const [isDragOver, setIsDragOver] = createSignal(false);
  const [initError, setInitError] = createSignal<string | null>(null);
  const [showPerfMonitor, setShowPerfMonitor] = createSignal(false);
  const [cameraPose, setCameraPose] = createSignal<CameraPose | null>(props.renderer.getCameraPose());
  const [projection, setProjection] = createSignal<CameraProjection>(props.renderer.getProjection());
  const [navMode, setNavMode] = createSignal<NavigationMode>(props.renderer.getNavigationMode());
  // C17 edges (on by default, Nick, 2026-11-20) and C25 antialiasing come from the workspace
  // store, which remembers them; the renderer follows the store.
  const edges = () => props.edges;
  const antialias = () => props.antialias;
  createEffect(() => props.renderer.setEdges(props.edges));
  createEffect(() => props.renderer.setAntialias(props.antialias));
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  let settingsRef: HTMLDivElement | undefined;
  dismissable(
    settingsOpen,
    () => setSettingsOpen(false),
    () => settingsRef,
    () => settingsRef?.querySelector<HTMLButtonElement>('.view-settings-btn')
  );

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

  const handleToggleEdges = () => props.onChangeEdges(!edges());

  const handleToggleAntialias = () => props.onChangeAntialias(!antialias());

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
        {/* View presets are on the view cube; this bar keeps framing, camera and display settings. */}
        <button
          class="btn btn-ghost btn-icon"
          onClick={() => props.renderer.fitToView()}
          title={t('viewer.fitTitle')}
          aria-label={t('viewer.fitTitle')}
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
        <Show when={(props.storeys?.length ?? 0) > 0 && props.onWalkStorey}>
          <select
            class="select nav-storey-select"
            value={props.walkStorey === null || props.walkStorey === undefined ? '' : String(props.walkStorey)}
            onChange={(e) =>
              props.onWalkStorey?.(e.currentTarget.value === '' ? null : Number(e.currentTarget.value))
            }
            title={t('viewer.storeyTitle')}
            style={{ 'font-size': '11px', height: '26px', padding: '0 6px', 'max-width': '130px' }}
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
        {/* Display settings that are set once and left: one gear, labelled switches inside. */}
        <div class="view-settings" ref={settingsRef}>
          <button
            type="button"
            class={`btn btn-ghost btn-icon view-settings-btn ${settingsOpen() ? 'active' : ''}`}
            aria-haspopup="true"
            aria-expanded={settingsOpen()}
            aria-controls="view-settings-menu"
            aria-label={t('viewer.viewSettingsTitle')}
            title={t('viewer.viewSettingsTitle')}
            onClick={() => setSettingsOpen((open) => !open)}
          >
            <Settings2 size={14} />
          </button>
          <div
            id="view-settings-menu"
            class={`view-settings-menu ${settingsOpen() ? 'open' : ''}`}
            role="group"
            aria-label={t('viewer.viewSettingsTitle')}
          >
            <SettingSwitch
              class="nav-edges-btn"
              on={edges()}
              icon={<Frame size={14} />}
              label={t('viewer.edgesLabel')}
              hint={t('viewer.edgesHint')}
              onToggle={handleToggleEdges}
            />
            <SettingSwitch
              class="nav-aa-btn"
              on={antialias()}
              icon={<Sparkles size={14} />}
              label={t('viewer.antialiasLabel')}
              hint={t('viewer.antialiasHint')}
              onToggle={handleToggleAntialias}
            />
            <SettingSwitch
              class="perf-toggle-btn"
              on={showPerfMonitor()}
              icon={<Activity size={14} />}
              label={t('viewer.perfMonitorLabel')}
              hint={t('viewer.perfMonitorHint')}
              onToggle={() => setShowPerfMonitor((prev) => !prev)}
            />
          </div>
        </div>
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

      {/* Empty viewport: what to do first, instead of a black canvas */}
      <Show when={props.isEmpty && !props.isWorking && !initError() && !isDragOver()}>
        <div class="viewport-empty" data-testid="viewport-empty">
          <div class="viewport-empty-card">
            <UploadCloud size={40} color="var(--accent-text)" />
            <h3 class="viewport-empty-title">{t('viewer.emptyTitle')}</h3>
            <p class="viewport-empty-text">{t('viewer.emptyText')}</p>
            <div class="viewport-empty-actions">
              <button type="button" class="btn btn-primary" onClick={() => props.onRequestOpenIfc?.()}>
                <Upload size={14} />
                <span>{t('header.openIfc')}</span>
              </button>
              <button type="button" class="btn btn-secondary" onClick={() => props.onRequestOpenLandXml?.()}>
                <span>{t('viewer.emptyOpenLandXml')}</span>
              </button>
            </div>
          </div>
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
