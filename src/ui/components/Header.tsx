import { createEffect, createSignal, onCleanup, Show, type Component } from 'solid-js';
import { Portal } from 'solid-js/web';
import { Calculator, ChartGantt,
  Upload,
  ChevronDown,
  Layers,
  Map as MapIcon,
  MapPin,
  Globe,
  Cpu,
  Info,
  X,
  PanelRightOpen,
  PanelRightClose
} from './icons';
import type { FilePort, OpenedFileSource } from '../../domain/files/FilePort';
import type { KernelPort } from '../../domain/kernel/KernelPort';
import noticeText from '../../../NOTICE.md?raw';
import { GeometryCacheControl } from './GeometryCacheControl';
import { SessionStorageControl } from './SessionStorageControl';
import { AppVersionTag, UpdateControl, UpdateHeaderBadge } from './UpdateControl';
import { UpdatePrompt } from './UpdatePrompt';
import { dismissable } from './dismissable';
import { getLocale, isLocaleId, setLocale, t, type LocaleId } from '../i18n';

interface HeaderProps {
  filePort: FilePort;
  /** For the geometry cache control. */
  kernel: Pick<KernelPort, 'getCacheUsage' | 'clearCache'>;
  onOpenFile: (file: OpenedFileSource) => void;
  onOpenFiles?: (files: readonly OpenedFileSource[]) => void;
  onOpenLandXmlFiles?: (files: readonly File[]) => void;
  onOpenBudgetFile?: (file: File) => void;
  isGisExpanded: boolean;
  onToggleGis: () => void;
  isTerrainOn: boolean;
  onToggleTerrain: () => void;
  isWorking: boolean;
  activeBackend?: 'webgpu' | 'webgl2' | null;
  isWebGpuAvailable?: boolean;
  modelCount?: number;
  rightDrawerOpen?: boolean;
  onToggleRightDrawer?: () => void;
  locale?: LocaleId;
  onChangeLocale?: (locale: LocaleId) => void;
  /** Hands out the IFC and LandXML pickers, for the viewport's empty state. */
  registerOpeners?: (openers: { ifc: () => void; landXml: () => void; budget: () => void }) => void;
  /** The planner and the budget, which are open under the model or in a window of their own. */
  onOpenPlanner?: () => void;
  onOpenBudget?: () => void;
  isPlannerOpen?: boolean;
  isBudgetOpen?: boolean;
}

export const Header: Component<HeaderProps> = (props) => {
  let fileInputRef: HTMLInputElement | undefined;
  let landXmlInputRef: HTMLInputElement | undefined;
  let budgetInputRef: HTMLInputElement | undefined;
  const [showAbout, setShowAbout] = createSignal(false);

  createEffect(() => {
    if (!showAbout()) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setShowAbout(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown, true));
  });

  const backend = () =>
    props.activeBackend !== undefined
      ? props.activeBackend
      : (props.isWebGpuAvailable ?? (typeof navigator !== 'undefined' && 'gpu' in navigator))
        ? 'webgpu'
        : null;

  const handleFileChange = (e: Event & { currentTarget: HTMLInputElement }) => {
    const files = Array.from(e.currentTarget.files ?? []);
    if (files.length > 0) {
      if (props.onOpenFiles) {
        props.onOpenFiles(files);
      } else {
        props.onOpenFile(files[0]);
      }
      e.currentTarget.value = '';
    }
  };

  const handleLandXmlChange = (e: Event & { currentTarget: HTMLInputElement }) => {
    const files = Array.from(e.currentTarget.files ?? []);
    e.currentTarget.value = '';
    if (files.length > 0) {
      props.onOpenLandXmlFiles?.(files);
    }
  };

  const openIfc = async () => {
    const { filePort, onOpenFiles, onOpenFile } = props;
    if (filePort.usesNativePicker) {
      const picked = await filePort.pickIfcFiles();
      if (picked.length === 0) return;
      if (onOpenFiles) {
        onOpenFiles(picked);
      } else {
        onOpenFile(picked[0]);
      }
      return;
    }
    fileInputRef?.click();
  };

  const openLandXml = () => landXmlInputRef?.click();

  // The viewport's empty state opens files through the same pickers.
  props.registerOpeners?.({ ifc: () => void openIfc(), landXml: openLandXml, budget: () => budgetInputRef?.click() });

  const [openMenu, setOpenMenu] = createSignal(false);
  let openMenuRef: HTMLDivElement | undefined;
  dismissable(
    openMenu,
    () => setOpenMenu(false),
    () => openMenuRef,
    () => openMenuRef?.querySelector<HTMLButtonElement>('.open-split-toggle')
  );

  return (
    <header class="app-header" data-testid="top-bar">
      <div class="brand">
        <div class="brand-icon">
          <Layers size={15} />
        </div>
        <span class="brand-title">VisorGuBIMGal</span>
        <AppVersionTag />
        <Show when={(props.modelCount ?? 0) > 0}>
          <span class="brand-badge tabular-nums">{props.modelCount}</span>
        </Show>
      </div>

      {/* What the work is done with, always in sight. */}
      <nav class="header-areas" aria-label={t('header.areas')}>
        <button
          type="button"
          class={`btn btn-sm header-area ${props.isPlannerOpen ? 'is-open' : ''}`}
          data-testid="open-planner"
          onClick={() => props.onOpenPlanner?.()}
          title={t('header.openPlannerTitle')}
        >
          <ChartGantt size={14} />
          <span>{t('cost.tabPlan')}</span>
        </button>
        <button
          type="button"
          class={`btn btn-sm header-area ${props.isBudgetOpen ? 'is-open' : ''}`}
          data-testid="open-budget"
          onClick={() => props.onOpenBudget?.()}
          title={t('header.openBudgetTitle')}
        >
          <Calculator size={14} />
          <span>{t('cost.title')}</span>
        </button>
      </nav>

      <div class="header-actions">
        {/* One open control: the main part opens an IFC (the native picker on the desktop, which
            streams large models to the native kernel); the arrow also offers LandXML and BC3. Dropping
            any of them on the viewport works too. */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".ifc"
          multiple
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
        <input
          ref={landXmlInputRef}
          type="file"
          accept=".xml,.landxml"
          multiple
          data-testid="landxml-file-input"
          style={{ display: 'none' }}
          onChange={handleLandXmlChange}
        />
        <input
          ref={budgetInputRef}
          type="file"
          accept=".bc3,.datos5d"
          data-testid="bc3-file-input"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) props.onOpenBudgetFile?.(file);
          }}
        />
        <div class="open-split" ref={openMenuRef}>
          <button
            type="button"
            class="btn btn-primary btn-sm open-split-main"
            disabled={props.isWorking}
            onClick={() => void openIfc()}
          >
            <Upload size={14} />
            <span>{props.isWorking ? t('header.loadingEllipsis') : t('header.openIfc')}</span>
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm open-split-toggle"
            aria-haspopup="menu"
            aria-expanded={openMenu()}
            aria-label={t('header.openMoreLabel')}
            title={t('header.openMoreLabel')}
            onClick={() => setOpenMenu((open) => !open)}
          >
            <ChevronDown size={14} />
          </button>
          <Show when={openMenu()}>
            <div class="open-split-menu" role="menu" aria-label={t('header.openMoreLabel')}>
              <button
                type="button"
                role="menuitem"
                class="open-split-item"
                disabled={props.isWorking}
                onClick={() => {
                  setOpenMenu(false);
                  void openIfc();
                }}
              >
                <span class="open-split-item-label">{t('header.openIfcItem')}</span>
                <span class="open-split-item-hint">.ifc</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="open-split-item"
                data-testid="open-landxml-btn"
                title={t('header.openLandXmlTitle')}
                onClick={() => {
                  setOpenMenu(false);
                  openLandXml();
                }}
              >
                <span class="open-split-item-label">{t('header.openLandXmlItem')}</span>
                <span class="open-split-item-hint">.xml, .landxml</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="open-split-item"
                data-testid="open-bc3-btn"
                title={t('cost.openTitle')}
                onClick={() => {
                  setOpenMenu(false);
                  budgetInputRef?.click();
                }}
              >
                <span class="open-split-item-label">{t('header.openBc3Item')}</span>
                <span class="open-split-item-hint">.bc3</span>
              </button>
            </div>
          </Show>
        </div>

        {/* GIS Toggle */}
        <button
          class={`btn btn-sm ${props.isGisExpanded ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => props.onToggleGis()}
          title={t('header.gisTitle')}
        >
          <MapPin size={14} />
          <span>{t('header.gisLabel')}</span>
        </button>

        {/* 3D terrain toggle */}
        <button
          type="button"
          class={`btn btn-sm ${props.isTerrainOn ? 'btn-primary' : 'btn-secondary'}`}
          data-testid="terrain-toggle"
          aria-pressed={props.isTerrainOn}
          onClick={() => props.onToggleTerrain()}
          title={t('terrain.toggleTitle')}
        >
          <MapIcon size={14} />
          <span>{t('terrain.toggle')}</span>
        </button>

        {/* The language and the graphics backend are in «Acerca de». */}

        {/* Desktop update badge (E6) */}
        <UpdateHeaderBadge onOpenAbout={() => setShowAbout(true)} />
        <UpdatePrompt />

        {/* Acerca de Button */}
        <button
          class="btn btn-ghost btn-sm"
          data-testid="about-btn"
          onClick={() => setShowAbout(true)}
          title={t('header.aboutTitle')}
        >
          <Info size={14} />
          <span>{t('header.aboutLabel')}</span>
        </button>

        {/* Right inspector collapse toggle */}
        <Show when={props.onToggleRightDrawer}>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            data-testid="toggle-right-drawer"
            aria-pressed={props.rightDrawerOpen ?? true}
            aria-label={t('app.tabs.properties')}
            onClick={() => props.onToggleRightDrawer?.()}
            title={t('app.tabs.properties')}
          >
            <Show when={props.rightDrawerOpen} fallback={<PanelRightOpen size={15} />}>
              <PanelRightClose size={15} />
            </Show>
          </button>
        </Show>
      </div>

      {/* Acerca de modal panel */}
      <Show when={showAbout()}>
        <Portal>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="about-modal-title"
            style={{
              position: 'fixed',
              inset: 0,
              'background-color': 'rgba(0, 0, 0, 0.7)',
              'backdrop-filter': 'blur(4px)',
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'center',
              'z-index': 9999,
              padding: '20px'
            }}
            onClick={() => setShowAbout(false)}
          >
            <div
              style={{
                'background-color': 'var(--surface-base)',
                border: '1px solid var(--border-default)',
                'border-radius': '8px',
                'max-width': '680px',
                width: '100%',
                'max-height': '80vh',
                display: 'flex',
                'flex-direction': 'column',
                'box-shadow': 'var(--shadow-modal)',
                overflow: 'hidden'
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                style={{
                  display: 'flex',
                  'align-items': 'center',
                  'justify-content': 'space-between',
                  padding: '12px 16px',
                  'border-bottom': '1px solid var(--surface-panel)',
                  'background-color': 'var(--surface-panel)'
                }}
              >
                <div
                  id="about-modal-title"
                  style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'font-weight': 600, 'font-size': '14px', color: 'var(--text-primary)' }}
                >
                  <Info size={16} color="var(--accent-text)" />
                  <span>{t('header.aboutModalTitle')}</span>
                </div>
                <button
                  type="button"
                  class="btn btn-ghost btn-icon"
                  data-testid="about-close"
                  onClick={() => setShowAbout(false)}
                  title={t('common.close')}
                  aria-label={t('common.close')}
                  style={{ padding: '4px' }}
                >
                  <X size={18} />
                </button>
              </div>
              {/* Preferences: the interface language (C18) and the graphics backend in use. */}
              <div class="about-prefs">
                <label class="about-pref-row">
                  <span class="about-pref-label">
                    <Globe size={13} />
                    <span>{t('header.languageLabel')}</span>
                  </span>
                  <select
                    class="select header-locale-select"
                    data-testid="locale-select"
                    aria-label={t('header.languageAriaLabel')}
                    title={t('header.languageTitle')}
                    value={props.locale ?? getLocale()}
                    onChange={(e) => {
                      const next = e.currentTarget.value;
                      if (!isLocaleId(next)) return;
                      if (props.onChangeLocale) {
                        props.onChangeLocale(next);
                      } else {
                        setLocale(next);
                      }
                    }}
                  >
                    <option value="es">{t('header.localeEs')}</option>
                    <option value="gl">{t('header.localeGl')}</option>
                    <option value="en">{t('header.localeEn')}</option>
                  </select>
                </label>
                <div class="about-pref-row">
                  <span class="about-pref-label">
                    <Cpu size={13} />
                    <span>{t('header.backendLabel')}</span>
                  </span>
                  <span
                    class={`status-badge ${backend() ? 'ready' : 'error'}`}
                    title={
                      backend() === 'webgpu'
                        ? t('header.backendTitleWebGpu')
                        : backend() === 'webgl2'
                          ? t('header.backendTitleWebGl2')
                          : t('header.backendTitleNone')
                    }
                  >
                    {backend() === 'webgpu'
                      ? t('header.backendBadgeWebGpu')
                      : backend() === 'webgl2'
                        ? t('header.backendBadgeWebGl2')
                        : t('header.backendBadgeNone')}
                  </span>
                </div>
              </div>
              <div
                style={{
                  padding: '16px',
                  'overflow-y': 'auto',
                  'font-size': '12px',
                  'line-height': 1.6,
                  color: 'var(--text-secondary)'
                }}
              >
                <pre
                  style={{
                    'font-family': 'var(--font-mono)',
                    'white-space': 'pre-wrap',
                    'word-break': 'break-word',
                    margin: 0
                  }}
                >
                  {noticeText}
                </pre>
              </div>
              <UpdateControl />
              <div
                style={{
                  padding: '10px 16px',
                  'border-top': '1px solid var(--surface-panel)',
                  display: 'flex',
                  'justify-content': 'space-between',
                  'align-items': 'center',
                  gap: '12px',
                  'background-color': 'var(--surface-base)'
                }}
              >
                <div style={{ display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
                  <GeometryCacheControl kernel={props.kernel} />
                  <SessionStorageControl />
                </div>
                <button class="btn btn-secondary" onClick={() => setShowAbout(false)}>
                  {t('common.close')}
                </button>
              </div>
            </div>
          </div>
        </Portal>
      </Show>
    </header>
  );
};
