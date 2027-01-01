import { createStore } from './createStore';
import { getLocale, setLocale as applyI18nLocale, subscribeLocale, t, type LocaleId } from '../i18n';
import type { WalkStorey } from '../viewer/storeyWalk';
export type { DockToolId, LeftTabId, RightTabId } from '../../domain/session/workspaceTabs';
import type { DockToolId, LeftTabId, RightTabId } from '../../domain/session/workspaceTabs';

export type ActiveBackend = 'webgpu' | 'webgl2' | null;

/** The groups of the GIS layers tab. */
export type GisGroup = 'terrain' | 'base' | 'wms';

/** With both side panels open, a narrow window would leave no room for the model. */
const hasRoomForDrawers = (): boolean => typeof window === 'undefined' || !(window.innerWidth < 1000);

export interface WorkspaceState {
  leftTab: LeftTabId;
  leftDrawerOpen: boolean;
  leftDrawerWidth: number;
  rightTab: RightTabId;
  rightDrawerOpen: boolean;
  rightDrawerWidth: number;
  activeDockTool: DockToolId;
  isGisExpanded: boolean;
  gisHeight: number;
  showMinimap: boolean;
  walkStorey: WalkStorey | null;
  statusText: string;
  isWorking: boolean;
  rendererError: string | null;
  activeBackend: ActiveBackend;
  locale: LocaleId;
  /** C17 edges and outlines; on by default, remembered between sessions. */
  edges: boolean;
  /** C25 antialiasing; on by default, remembered between sessions. */
  antialias: boolean;
  /** The ground in 3D under a georeferenced model; off by default. */
  terrain: boolean;
  /** Per cent. */
  terrainOpacity: number;
  /** Ids in the GIS catalogue; null takes the best one where the model is. */
  gisTerrain: string | null;
  gisBase: string | null;
  /** Opacity, per cent, of the overlays that are on, by id. */
  gisOverlays: Readonly<Record<string, number>>;
  /** Groups of layers folded in the panel. */
  gisFolded: readonly string[];
}

const DEFAULT_DRAWER_WIDTH = 300;
const MIN_DRAWER_WIDTH = 240;
const MAX_DRAWER_WIDTH = 440;
const DEFAULT_GIS_HEIGHT = 260;
const MIN_GIS_HEIGHT = 140;
const MAX_GIS_HEIGHT = 1200;

function clampDrawerWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_DRAWER_WIDTH;
  return Math.max(MIN_DRAWER_WIDTH, Math.min(MAX_DRAWER_WIDTH, Math.round(width)));
}

/** Per cent. Below it the ground could not be told from no ground at all. */
export const MIN_TERRAIN_OPACITY = 10;

function clampTerrainOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return 100;
  return Math.max(MIN_TERRAIN_OPACITY, Math.min(100, Math.round(opacity)));
}

function clampGisHeight(height: number): number {
  if (!Number.isFinite(height)) return DEFAULT_GIS_HEIGHT;
  return Math.max(MIN_GIS_HEIGHT, Math.min(MAX_GIS_HEIGHT, Math.round(height)));
}

/** Height the 3D view keeps above the GIS map, in px. */
export const MIN_3D_VIEW_HEIGHT = 100;

/**
 * GIS map height that fits a centre area `viewportHeight` px tall (the 3D view plus the map),
 * leaving the 3D view at least `MIN_3D_VIEW_HEIGHT`. A short area gets a smaller limit, never a
 * larger one; the map never goes below its minimum. `viewportHeight` 0 (not laid out yet):
 * the store's own limits only.
 */
export function clampGisHeightToViewport(height: number, viewportHeight: number): number {
  const limited = clampGisHeight(height);
  if (!(viewportHeight > 0)) return limited;
  const maxAllowed = Math.max(MIN_GIS_HEIGHT, Math.round(viewportHeight) - MIN_3D_VIEW_HEIGHT);
  return Math.min(limited, maxAllowed);
}

function initialWorkspaceState(): WorkspaceState {
  return {
    leftTab: 'models',
    leftDrawerOpen: hasRoomForDrawers(),
    leftDrawerWidth: DEFAULT_DRAWER_WIDTH,
    rightTab: 'props',
    rightDrawerOpen: true,
    rightDrawerWidth: DEFAULT_DRAWER_WIDTH,
    activeDockTool: null,
    isGisExpanded: false,
    gisHeight: DEFAULT_GIS_HEIGHT,
    showMinimap: false,
    walkStorey: null,
    statusText: t('app.statusReady'),
    isWorking: false,
    rendererError: null,
    activeBackend: null,
    locale: getLocale(),
    edges: true,
    antialias: true,
    terrain: false,
    terrainOpacity: 100,
    gisTerrain: null,
    gisBase: null,
    gisOverlays: {},
    gisFolded: []
  };
}

export function createWorkspaceStore() {
  const store = createStore<WorkspaceState>(initialWorkspaceState);

  return {
    ...store,

    setLeftTab(tab: LeftTabId): void {
      store.setState({ leftTab: tab, leftDrawerOpen: true });
    },

    toggleLeftRailTab(tab: LeftTabId): void {
      const { leftTab, leftDrawerOpen } = store.getState();
      if (leftTab === tab && leftDrawerOpen) {
        store.setState({ leftDrawerOpen: false });
      } else {
        store.setState({ leftTab: tab, leftDrawerOpen: true });
      }
    },

    setLeftDrawerOpen(open: boolean): void {
      store.setState({ leftDrawerOpen: open });
    },

    setLeftDrawerWidth(width: number): void {
      store.setState({ leftDrawerWidth: clampDrawerWidth(width) });
    },

    setRightTab(tab: RightTabId): void {
      store.setState({ rightTab: tab, rightDrawerOpen: true });
    },

    toggleRightDrawer(open?: boolean): void {
      const next = open ?? !store.getState().rightDrawerOpen;
      store.setState({ rightDrawerOpen: next });
    },

    setRightDrawerWidth(width: number): void {
      store.setState({ rightDrawerWidth: clampDrawerWidth(width) });
    },

    toggleDockTool(tool: Exclude<DockToolId, null>): void {
      const current = store.getState().activeDockTool;
      store.setState({ activeDockTool: current === tool ? null : tool });
    },

    closeDockTool(): void {
      if (store.getState().activeDockTool !== null) {
        store.setState({ activeDockTool: null });
      }
    },

    setGisExpanded(expanded: boolean): void {
      store.setState({ isGisExpanded: expanded });
    },

    toggleGis(): void {
      store.setState((prev) => ({ ...prev, isGisExpanded: !prev.isGisExpanded }));
    },

    setGisHeight(height: number): void {
      store.setState({ gisHeight: clampGisHeight(height) });
    },

    setShowMinimap(show: boolean): void {
      store.setState({ showMinimap: show });
    },

    toggleMinimap(): void {
      store.setState((prev) => ({ ...prev, showMinimap: !prev.showMinimap }));
    },

    setWalkStorey(storey: WalkStorey | null): void {
      store.setState((prev) => ({
        ...prev,
        walkStorey: storey,
        showMinimap: storey ? true : prev.showMinimap
      }));
    },

    setStatusText(statusText: string): void {
      store.setState({ statusText });
    },

    setIsWorking(isWorking: boolean): void {
      store.setState({ isWorking });
    },

    setRendererError(rendererError: string | null): void {
      store.setState({ rendererError });
    },

    setActiveBackend(activeBackend: ActiveBackend): void {
      store.setState({ activeBackend });
    },

    setEdges(edges: boolean): void {
      store.setState({ edges });
    },

    setAntialias(antialias: boolean): void {
      store.setState({ antialias });
    },

    setTerrain(terrain: boolean): void {
      store.setState({ terrain });
    },

    setTerrainOpacity(terrainOpacity: number): void {
      store.setState({ terrainOpacity: clampTerrainOpacity(terrainOpacity) });
    },

    setGisTerrain(gisTerrain: string): void {
      store.setState({ gisTerrain });
    },

    setGisBase(gisBase: string): void {
      store.setState({ gisBase });
    },

    /** `opacity` null turns it off. */
    setGisOverlay(id: string, opacity: number | null): void {
      const { [id]: _, ...rest } = store.getState().gisOverlays;
      store.setState({ gisOverlays: opacity === null ? rest : { ...rest, [id]: clampTerrainOpacity(opacity) } });
    },

    toggleGisGroup(group: GisGroup): void {
      const { gisFolded } = store.getState();
      store.setState({
        gisFolded: gisFolded.includes(group) ? gisFolded.filter((id) => id !== group) : [...gisFolded, group]
      });
    },

    setLocale(locale: LocaleId): void {
      const prevReady = t('app.statusReady');
      const wasReady = store.getState().statusText === prevReady;
      applyI18nLocale(locale);
      store.setState({
        locale: getLocale(),
        ...(wasReady ? { statusText: t('app.statusReady') } : {})
      });
    },

    hydratePrefs(prefs: {
      leftDrawerOpen: boolean;
      leftDrawerWidth: number;
      rightDrawerOpen: boolean;
      rightDrawerWidth: number;
      leftTab: LeftTabId;
      rightTab: RightTabId;
      locale: LocaleId;
      /** Absent in sessions saved before they were remembered: left as they are. */
      edges?: boolean;
      antialias?: boolean;
      isGisExpanded?: boolean;
      gisHeight?: number;
      showMinimap?: boolean;
      activeDockTool?: DockToolId;
      terrain?: boolean;
      terrainOpacity?: number;
      gisTerrain?: string | null;
      gisBase?: string | null;
      gisOverlays?: Readonly<Record<string, number>>;
      gisFolded?: readonly string[];
    }): void {
      const prevReady = t('app.statusReady');
      const wasReady = store.getState().statusText === prevReady;
      applyI18nLocale(prefs.locale);
      store.setState({
        leftDrawerOpen: prefs.leftDrawerOpen,
        leftDrawerWidth: clampDrawerWidth(prefs.leftDrawerWidth),
        rightDrawerOpen: prefs.rightDrawerOpen,
        rightDrawerWidth: clampDrawerWidth(prefs.rightDrawerWidth),
        leftTab: prefs.leftTab,
        rightTab: prefs.rightTab,
        locale: getLocale(),
        ...(prefs.edges !== undefined ? { edges: prefs.edges } : {}),
        ...(prefs.antialias !== undefined ? { antialias: prefs.antialias } : {}),
        ...(prefs.isGisExpanded !== undefined ? { isGisExpanded: prefs.isGisExpanded } : {}),
        ...(prefs.gisHeight !== undefined ? { gisHeight: clampGisHeight(prefs.gisHeight) } : {}),
        ...(prefs.showMinimap !== undefined ? { showMinimap: prefs.showMinimap } : {}),
        ...(prefs.activeDockTool !== undefined ? { activeDockTool: prefs.activeDockTool } : {}),
        ...(prefs.terrain !== undefined ? { terrain: prefs.terrain } : {}),
        ...(prefs.terrainOpacity !== undefined
          ? { terrainOpacity: clampTerrainOpacity(prefs.terrainOpacity) }
          : {}),
        ...(prefs.gisTerrain !== undefined ? { gisTerrain: prefs.gisTerrain } : {}),
        ...(prefs.gisBase !== undefined ? { gisBase: prefs.gisBase } : {}),
        ...(prefs.gisFolded !== undefined ? { gisFolded: prefs.gisFolded } : {}),
        ...(prefs.gisOverlays !== undefined
          ? {
              gisOverlays: Object.fromEntries(
                Object.entries(prefs.gisOverlays).map(([id, opacity]) => [id, clampTerrainOpacity(opacity)])
              )
            }
          : {}),
        ...(wasReady ? { statusText: t('app.statusReady') } : {})
      });
    },

    resetLayoutPrefs(): void {
      store.setState({
        leftDrawerOpen: hasRoomForDrawers(),
        leftDrawerWidth: DEFAULT_DRAWER_WIDTH,
        rightDrawerOpen: true,
        rightDrawerWidth: DEFAULT_DRAWER_WIDTH,
        leftTab: 'models',
        rightTab: 'props',
        isGisExpanded: false,
        gisHeight: DEFAULT_GIS_HEIGHT,
        showMinimap: false,
        activeDockTool: null,
        edges: true,
        antialias: true,
        terrain: false,
        terrainOpacity: 100,
        gisTerrain: null,
        gisBase: null,
        gisOverlays: {},
        gisFolded: []
      });
    }
  };
}

export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;

export const workspaceStore = createWorkspaceStore();

// Keep singleton store in sync if `setLocale` is called directly elsewhere.
subscribeLocale(() => {
  const locale = getLocale();
  if (workspaceStore.getState().locale !== locale) {
    workspaceStore.setState({ locale });
  }
});
