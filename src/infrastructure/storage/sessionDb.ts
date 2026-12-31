import { cleanCertifications, type Certification } from '../../domain/cost/certification';
import type { BudgetDraft } from '../../domain/cost/budgetStep';
import type { Bc3Charset } from '../../domain/cost/charset';
import { isValidSelectionSet, type SelectionSet } from '../../domain/selection/selectionSets';
import {
  cleanCostLinks,
  isValidConstructionSchedule,
  isValidIsoDate,
  rollPlanDates,
  isValidVisual4dPreset,
  type ConstructionSchedule,
  type Visual4dPreset
} from '../../domain/schedule4d/types';
import type { BcfProject, BcfTopic, BcfViewpoint } from '../../domain/bcf/bcfTypes';
import type { ClashPresetId } from '../../domain/clash/ClashTypes';
import type { SavedView } from '../../domain/views/savedViewTypes';
import { sanitizeScene, type PersistedScene } from '../../domain/session/persistedScene';
import { LEFT_TABS, type DockToolId, type LeftTabId, type RightTabId } from '../../domain/session/workspaceTabs';
import type { LocaleId } from '../../shared/i18n';

/**
 * Local-only browser session persistence backed by IndexedDB (P1).
 * Persists saved 3D views, BCF issues/viewpoints (including binary snapshots),
 * clash detection rules (including K1 penetration threshold), UI layout
 * preferences, and the open models with the state of the viewer (docs/18).
 * Nothing leaves the browser; corrupt or outdated envelopes degrade safely
 * to `null` (R8).
 */

export const SESSION_DB_NAME = 'visor-gubim-session';
export const SESSION_DB_VERSION = 1;
export const SESSION_STORE_NAME = 'records';
export const SESSION_SCHEMA_VERSION = 1;

export type SessionSectionKey = 'views' | 'bcf' | 'clash' | 'ui' | 'selectionSets' | 'schedule4d' | 'budget' | 'scene';
/** A model's file is kept whole, under its model's id. */
export type SessionRecordKey = SessionSectionKey | `file:${string}`;

export interface SessionEnvelope<T> {
  version: number;
  updatedAt: number;
  data: T;
}

export interface PersistedViewsData {
  savedViews: SavedView[];
  nextIndex: number;
}

export interface PersistedBcfData {
  project: BcfProject;
  activeTopicGuid: string | null;
}

export interface PersistedClashPrefs {
  preset: ClashPresetId;
  classA: string;
  classB: string;
  storeyA: string;
  storeyB: string;
  clearanceText: string;
  ignoreBelowText: string;
  showIgnored: boolean;
  mergeToleranceText: string;
}

export interface PersistedUiPrefs {
  leftDrawerOpen: boolean;
  leftDrawerWidth: number;
  rightDrawerOpen: boolean;
  rightDrawerWidth: number;
  leftTab: LeftTabId;
  rightTab: RightTabId;
  locale: LocaleId;
  /** View settings (C17 edges, C25 antialiasing); both on when absent or invalid. */
  edges: boolean;
  antialias: boolean;
  /** Absent in sessions saved before they were remembered. */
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
}

export interface PersistedSelectionSetsData {
  sets: SelectionSet[];
}

export interface PersistedSchedule4dData {
  schedule: ConstructionSchedule | null;
  activeDate?: string;
  visualPreset?: Visual4dPreset;
}

export interface PersistedBudgetData {
  name: string;
  /** The BC3 file as it was opened. */
  file: Blob;
  charset: Bc3Charset | null;
  /** Against the items of the file. Absent in sessions from before they existed. */
  certifications?: Certification[];
  /** When each one last changed, those removed included: another tab may have the same budget. */
  clock?: Array<[number: number, at: number]>;
  /** Of the bytes of the file, and the revision when it was changed. */
  print?: string;
  /** What was changed since the file was opened. */
  draft?: BudgetDraft;
}

export interface LoadedSession {
  views: PersistedViewsData | null;
  bcf: PersistedBcfData | null;
  clash: PersistedClashPrefs | null;
  ui: PersistedUiPrefs | null;
  selectionSets: PersistedSelectionSetsData | null;
  schedule4d: PersistedSchedule4dData | null;
}

export interface SessionSummary {
  available: boolean;
  modelsCount: number;
  viewsCount: number;
  bcfTopicsCount: number;
  selectionSetsCount: number;
  hasClashPrefs: boolean;
  hasUiPrefs: boolean;
  /** A plan or a budget. */
  hasWork: boolean;
}

export interface SessionBackend {
  readonly available: boolean;
  get(key: SessionRecordKey): Promise<unknown>;
  /** Rejects when the value could not be stored, for want of room for example. */
  put(key: SessionRecordKey, value: unknown): Promise<void>;
  delete(key: SessionRecordKey): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

const VALID_PRESETS = new Set<ClashPresetId>(['all-vs-all', 'pipes-vs-structure', 'custom']);
const VALID_LEFT_TABS = new Set<LeftTabId>(LEFT_TABS);
const VALID_RIGHT_TABS = new Set<RightTabId>(['props', 'qto', 'schedule4d', 'dxf', 'ids', 'bcf']);
const VALID_DOCK_TOOLS = new Set<unknown>(['display', 'section', 'measure', 'color', 'views', null]);
const VALID_LOCALES = new Set<LocaleId>(['es', 'gl', 'en']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isFiniteVec3 = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) &&
  v.length === 3 &&
  typeof v[0] === 'number' &&
  Number.isFinite(v[0]) &&
  typeof v[1] === 'number' &&
  Number.isFinite(v[1]) &&
  typeof v[2] === 'number' &&
  Number.isFinite(v[2]);

function clampDrawerWidth(width: number): number {
  if (!Number.isFinite(width)) return 300;
  return Math.max(240, Math.min(440, Math.round(width)));
}

function unwrapEnvelope(raw: unknown): unknown {
  if (!isRecord(raw)) return null;
  if (raw.version !== SESSION_SCHEMA_VERSION) return null;
  return raw.data;
}

function wrapEnvelope<T>(data: T): SessionEnvelope<T> {
  return {
    version: SESSION_SCHEMA_VERSION,
    updatedAt: Date.now(),
    data
  };
}

function isValidSavedView(v: unknown): v is SavedView {
  if (!isRecord(v)) return false;
  if (typeof v.id !== 'string' || v.id.length === 0) return false;
  if (typeof v.name !== 'string') return false;
  if (!isRecord(v.camera)) return false;
  if (!isFiniteVec3(v.camera.target)) return false;
  if (
    typeof v.camera.distance !== 'number' ||
    !Number.isFinite(v.camera.distance) ||
    typeof v.camera.azimuth !== 'number' ||
    !Number.isFinite(v.camera.azimuth) ||
    typeof v.camera.elevation !== 'number' ||
    !Number.isFinite(v.camera.elevation)
  ) {
    return false;
  }
  if (!Array.isArray(v.hiddenModelIds) || !isRecord(v.displayRule) || !isRecord(v.section)) {
    return false;
  }
  return true;
}

export function sanitizeViewsPayload(raw: unknown): PersistedViewsData | null {
  const data = unwrapEnvelope(raw);
  if (!isRecord(data) || !Array.isArray(data.savedViews)) return null;
  const savedViews = data.savedViews.filter(isValidSavedView);
  const rawNext = typeof data.nextIndex === 'number' && Number.isFinite(data.nextIndex)
    ? Math.floor(data.nextIndex)
    : savedViews.length + 1;
  return {
    savedViews,
    nextIndex: Math.max(1, rawNext, savedViews.length + 1)
  };
}

function normalizeBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return new Uint8Array(raw);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  }
  return null;
}

function sanitizeViewpoint(raw: unknown): BcfViewpoint | null {
  if (!isRecord(raw) || typeof raw.guid !== 'string' || raw.guid.length === 0) return null;
  let snapshot: BcfViewpoint['snapshot'] | undefined;
  if (isRecord(raw.snapshot)) {
    const bytes = normalizeBytes(raw.snapshot.bytes);
    const fmt = raw.snapshot.format === 'jpg' ? 'jpg' : raw.snapshot.format === 'png' ? 'png' : null;
    if (bytes && fmt) {
      snapshot = { bytes, format: fmt };
    }
  }
  return {
    ...(raw as unknown as BcfViewpoint),
    selection: Array.isArray(raw.selection) ? (raw.selection as BcfViewpoint['selection']) : [],
    coloring: Array.isArray(raw.coloring) ? (raw.coloring as BcfViewpoint['coloring']) : [],
    lines: Array.isArray(raw.lines) ? (raw.lines as BcfViewpoint['lines']) : [],
    clippingPlanes: Array.isArray(raw.clippingPlanes)
      ? (raw.clippingPlanes as BcfViewpoint['clippingPlanes'])
      : [],
    bitmaps: Array.isArray(raw.bitmaps) ? (raw.bitmaps as BcfViewpoint['bitmaps']) : [],
    snapshot
  };
}

function sanitizeTopic(raw: unknown): BcfTopic | null {
  if (!isRecord(raw) || typeof raw.guid !== 'string' || typeof raw.title !== 'string') return null;
  const viewpoints = Array.isArray(raw.viewpoints)
    ? raw.viewpoints.map(sanitizeViewpoint).filter((v): v is BcfViewpoint => v !== null)
    : [];
  return {
    ...(raw as unknown as BcfTopic),
    topicType: typeof raw.topicType === 'string' ? raw.topicType : 'Issue',
    topicStatus: typeof raw.topicStatus === 'string' ? raw.topicStatus : 'Open',
    referenceLinks: Array.isArray(raw.referenceLinks) ? (raw.referenceLinks as string[]) : [],
    labels: Array.isArray(raw.labels) ? (raw.labels as string[]) : [],
    documentReferences: Array.isArray(raw.documentReferences)
      ? (raw.documentReferences as BcfTopic['documentReferences'])
      : [],
    relatedTopics: Array.isArray(raw.relatedTopics) ? (raw.relatedTopics as string[]) : [],
    comments: Array.isArray(raw.comments) ? (raw.comments as BcfTopic['comments']) : [],
    files: Array.isArray(raw.files) ? (raw.files as BcfTopic['files']) : [],
    viewpoints
  };
}

export function sanitizeBcfPayload(raw: unknown): PersistedBcfData | null {
  const data = unwrapEnvelope(raw);
  if (!isRecord(data) || !isRecord(data.project)) return null;
  const proj = data.project;
  if (!Array.isArray(proj.topics) || !isRecord(proj.extensions)) return null;

  const otherFiles = new Map<string, Uint8Array>();
  if (proj.otherFiles instanceof Map) {
    for (const [k, v] of proj.otherFiles.entries()) {
      const bytes = normalizeBytes(v);
      if (typeof k === 'string' && bytes) otherFiles.set(k, bytes);
    }
  } else if (Array.isArray(proj.otherFiles)) {
    for (const entry of proj.otherFiles) {
      if (Array.isArray(entry) && typeof entry[0] === 'string') {
        const bytes = normalizeBytes(entry[1]);
        if (bytes) otherFiles.set(entry[0], bytes);
      }
    }
  }

  const topics = proj.topics.map(sanitizeTopic).filter((t): t is BcfTopic => t !== null);
  const project: BcfProject = {
    version: proj.version === '2.1' ? '2.1' : '3.0',
    project: isRecord(proj.project) && typeof proj.project.projectId === 'string'
      ? {
          projectId: proj.project.projectId,
          name: typeof proj.project.name === 'string' ? proj.project.name : undefined
        }
      : undefined,
    extensions: {
      topicTypes: Array.isArray(proj.extensions.topicTypes) ? [...(proj.extensions.topicTypes as string[])] : [],
      topicStatuses: Array.isArray(proj.extensions.topicStatuses)
        ? [...(proj.extensions.topicStatuses as string[])]
        : [],
      priorities: Array.isArray(proj.extensions.priorities) ? [...(proj.extensions.priorities as string[])] : [],
      topicLabels: Array.isArray(proj.extensions.topicLabels)
        ? [...(proj.extensions.topicLabels as string[])]
        : [],
      users: Array.isArray(proj.extensions.users) ? [...(proj.extensions.users as string[])] : [],
      stages: Array.isArray(proj.extensions.stages) ? [...(proj.extensions.stages as string[])] : [],
      snippetTypes: Array.isArray(proj.extensions.snippetTypes)
        ? [...(proj.extensions.snippetTypes as string[])]
        : []
    },
    topics,
    otherFiles
  };

  const rawGuid = typeof data.activeTopicGuid === 'string' ? data.activeTopicGuid : null;
  const activeTopicGuid = rawGuid && topics.some((t) => t.guid === rawGuid) ? rawGuid : topics[0]?.guid ?? null;
  return { project, activeTopicGuid };
}

export function sanitizeClashPrefsPayload(raw: unknown): PersistedClashPrefs | null {
  const data = unwrapEnvelope(raw);
  if (!isRecord(data)) return null;
  const preset = VALID_PRESETS.has(data.preset as ClashPresetId)
    ? (data.preset as ClashPresetId)
    : 'all-vs-all';
  return {
    preset,
    classA: typeof data.classA === 'string' ? data.classA : '',
    classB: typeof data.classB === 'string' ? data.classB : '',
    storeyA: typeof data.storeyA === 'string' ? data.storeyA : '',
    storeyB: typeof data.storeyB === 'string' ? data.storeyB : '',
    clearanceText: typeof data.clearanceText === 'string' ? data.clearanceText : '0',
    ignoreBelowText: typeof data.ignoreBelowText === 'string' ? data.ignoreBelowText : '0',
    showIgnored: typeof data.showIgnored === 'boolean' ? data.showIgnored : false,
    mergeToleranceText: typeof data.mergeToleranceText === 'string' ? data.mergeToleranceText : '20'
  };
}

export function sanitizeSelectionSetsPayload(raw: unknown): PersistedSelectionSetsData | null {
  const data = unwrapEnvelope(raw);
  if (!isRecord(data) || !Array.isArray(data.sets)) return null;
  const sets = data.sets.filter(isValidSelectionSet).map((s) => ({
    ...s,
    criteria: s.criteria.map((c) => ({ ...c })),
    createdAt: typeof s.createdAt === 'number' && Number.isFinite(s.createdAt) ? s.createdAt : Date.now(),
    updatedAt: typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) ? s.updatedAt : Date.now()
  }));
  return { sets };
}

const CHARSETS: ReadonlySet<unknown> = new Set<Bc3Charset>(['ANSI', '850', '437', 'UTF-8']);

/** Only its outline: who puts the changes back also looks at what they add up to. */
const isDraft = (raw: unknown): raw is BudgetDraft =>
  isRecord(raw) &&
  typeof raw.revision === 'string' &&
  (raw.saved === null || typeof raw.saved === 'string') &&
  typeof raw.pem === 'number' &&
  isRecord(raw.patch) &&
  isRecord(raw.patch.fields) &&
  Array.isArray(raw.patch.concepts);

export function sanitizeBudgetPayload(raw: unknown): PersistedBudgetData | null {
  const data = unwrapEnvelope(raw);
  if (!isRecord(data) || typeof data.name !== 'string' || !(data.file instanceof Blob)) return null;
  return {
    name: data.name,
    file: data.file,
    charset: CHARSETS.has(data.charset) ? (data.charset as Bc3Charset) : null,
    certifications: cleanCertifications(data.certifications),
    ...(Array.isArray(data.clock)
      ? { clock: data.clock.filter((e): e is [number, number] => Array.isArray(e) && Number.isInteger(e[0]) && Number.isFinite(e[1])) }
      : {}),
    ...(typeof data.print === 'string' ? { print: data.print } : {}),
    ...(isDraft(data.draft) ? { draft: data.draft } : {})
  };
}

export function sanitizeSchedule4dPayload(raw: unknown): PersistedSchedule4dData | null {
  const data = unwrapEnvelope(raw);
  if (!isRecord(data)) return null;
  if (data.schedule === null) {
    return { schedule: null };
  }
  const schedule = rollPlanDates(data.schedule);
  if (!isValidConstructionSchedule(schedule)) return null;
  const activeDate = isValidIsoDate(data.activeDate) ? data.activeDate : undefined;
  const visualPreset = isValidVisual4dPreset(data.visualPreset) ? data.visualPreset : undefined;
  return {
    schedule: {
      ...schedule,
      ...(schedule.calendar
        ? {
            calendar: {
              mode: schedule.calendar.mode,
              ...(schedule.calendar.workdays
                ? { workdays: [...schedule.calendar.workdays] }
                : {}),
              ...(schedule.calendar.holidays
                ? { holidays: [...schedule.calendar.holidays] }
                : {})
            }
          }
        : {}),
      ...(schedule.default_method ? { default_method: schedule.default_method } : {}),
      ...(schedule.site_equipment
        ? {
            site_equipment: schedule.site_equipment.map((eq) => ({
              ...eq,
              base: [eq.base[0], eq.base[1], eq.base[2]] as [number, number, number]
            }))
          }
        : {}),
      steps: schedule.steps.map((s) => ({
        ...s,
        depends_on: [...s.depends_on],
        ...(s.links ? { links: s.links.map((l) => ({ ...l })) } : {}),
        ...(s.constraint ? { constraint: { ...s.constraint } } : {}),
        ...(s.install ? { install: { ...s.install } } : {}),
        ...(s.assignments ? { assignments: s.assignments.map((a) => ({ ...a })) } : {}),
        ...(s.cost_links ? { cost_links: cleanCostLinks(s.cost_links) } : {}),
        ...(s.actual_cost === undefined || (Number.isFinite(s.actual_cost) && s.actual_cost >= 0) ? {} : { actual_cost: undefined }),
        ...(s.leveling ? { leveling: { ...s.leveling } } : {}),
        ifc_guids: [...s.ifc_guids]
      }))
    },
    activeDate,
    ...(visualPreset ? { visualPreset } : {})
  };
}

export function sanitizeUiPrefsPayload(raw: unknown): PersistedUiPrefs | null {
  const data = unwrapEnvelope(raw);
  if (!isRecord(data)) return null;
  return {
    leftDrawerOpen: typeof data.leftDrawerOpen === 'boolean' ? data.leftDrawerOpen : true,
    leftDrawerWidth: clampDrawerWidth(
      typeof data.leftDrawerWidth === 'number' ? data.leftDrawerWidth : 300
    ),
    rightDrawerOpen: typeof data.rightDrawerOpen === 'boolean' ? data.rightDrawerOpen : true,
    rightDrawerWidth: clampDrawerWidth(
      typeof data.rightDrawerWidth === 'number' ? data.rightDrawerWidth : 300
    ),
    leftTab: VALID_LEFT_TABS.has(data.leftTab as LeftTabId) ? (data.leftTab as LeftTabId) : 'models',
    rightTab: VALID_RIGHT_TABS.has(data.rightTab as RightTabId) ? (data.rightTab as RightTabId) : 'props',
    locale: VALID_LOCALES.has(data.locale as LocaleId) ? (data.locale as LocaleId) : 'es',
    edges: typeof data.edges === 'boolean' ? data.edges : true,
    antialias: typeof data.antialias === 'boolean' ? data.antialias : true,
    ...(typeof data.isGisExpanded === 'boolean' ? { isGisExpanded: data.isGisExpanded } : {}),
    ...(typeof data.gisHeight === 'number' ? { gisHeight: data.gisHeight } : {}),
    ...(typeof data.showMinimap === 'boolean' ? { showMinimap: data.showMinimap } : {}),
    ...(VALID_DOCK_TOOLS.has(data.activeDockTool) ? { activeDockTool: data.activeDockTool as DockToolId } : {}),
    ...(typeof data.terrain === 'boolean' ? { terrain: data.terrain } : {}),
    ...(typeof data.terrainOpacity === 'number' ? { terrainOpacity: data.terrainOpacity } : {}),
    ...(typeof data.gisTerrain === 'string' ? { gisTerrain: data.gisTerrain } : {}),
    ...(typeof data.gisBase === 'string' ? { gisBase: data.gisBase } : {}),
    ...(Array.isArray(data.gisFolded)
      ? { gisFolded: data.gisFolded.filter((id): id is string => typeof id === 'string') }
      : {}),
    ...(isRecord(data.gisOverlays)
      ? {
          gisOverlays: Object.fromEntries(
            Object.entries(data.gisOverlays).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
          )
        }
      : {})
  };
}

/** In-memory backend used by unit tests and environments without IndexedDB. */
export function createMemorySessionBackend(available = true): SessionBackend {
  const map = new Map<SessionRecordKey, unknown>();
  return {
    available,
    async get(key) {
      return map.get(key);
    },
    async put(key, value) {
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      map.delete(key);
    },
    async keys() {
      return [...map.keys()];
    },
    async clear() {
      map.clear();
    }
  };
}

/** Browser IndexedDB backend; degrades cleanly if blocked or unavailable. */
export function createIndexedDbBackend(dbName = SESSION_DB_NAME): SessionBackend {
  const hasIdb = typeof indexedDB !== 'undefined' && indexedDB !== null;
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  const openDb = (): Promise<IDBDatabase | null> => {
    if (!hasIdb) return Promise.resolve(null);
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase | null>((resolve) => {
        try {
          const req = indexedDB.open(dbName, SESSION_DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(SESSION_STORE_NAME)) {
              db.createObjectStore(SESSION_STORE_NAME);
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return dbPromise;
  };

  return {
    available: hasIdb,
    async get(key) {
      const db = await openDb();
      if (!db) return undefined;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(SESSION_STORE_NAME, 'readonly');
          const req = tx.objectStore(SESSION_STORE_NAME).get(key);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
    },
    async put(key, value) {
      const db = await openDb();
      if (!db) throw new Error('IndexedDB is not available');
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(SESSION_STORE_NAME, 'readwrite');
        tx.objectStore(SESSION_STORE_NAME).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    },
    async delete(key) {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(SESSION_STORE_NAME, 'readwrite');
          tx.objectStore(SESSION_STORE_NAME).delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
    async keys() {
      const db = await openDb();
      if (!db) return [];
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(SESSION_STORE_NAME, 'readonly');
          const req = tx.objectStore(SESSION_STORE_NAME).getAllKeys();
          req.onsuccess = () => resolve(req.result.map(String));
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    },
    async clear() {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(SESSION_STORE_NAME, 'readwrite');
          tx.objectStore(SESSION_STORE_NAME).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    }
  };
}

export function createSessionPersistence(backend: SessionBackend) {
  let askedToPersist = false;

  return {
    get available(): boolean {
      return backend.available;
    },

    async loadAll(): Promise<LoadedSession> {
      try {
        const [rawViews, rawBcf, rawClash, rawUi, rawSelectionSets, rawSchedule4d] = await Promise.all([
          backend.get('views'),
          backend.get('bcf'),
          backend.get('clash'),
          backend.get('ui'),
          backend.get('selectionSets'),
          backend.get('schedule4d')
        ]);
        return {
          views: sanitizeViewsPayload(rawViews),
          bcf: sanitizeBcfPayload(rawBcf),
          clash: sanitizeClashPrefsPayload(rawClash),
          ui: sanitizeUiPrefsPayload(rawUi),
          selectionSets: sanitizeSelectionSetsPayload(rawSelectionSets),
          schedule4d: sanitizeSchedule4dPayload(rawSchedule4d)
        };
      } catch {
        return { views: null, bcf: null, clash: null, ui: null, selectionSets: null, schedule4d: null };
      }
    },

    /** Whether they were stored. */
    async saveViews(data: PersistedViewsData): Promise<boolean> {
      try {
        await backend.put('views', wrapEnvelope(data));
        return true;
      } catch {
        return false;
      }
    },

    /** Whether it was stored. */
    async saveBcf(data: PersistedBcfData): Promise<boolean> {
      try {
        const serializableProject = {
          ...data.project,
          otherFiles: Array.from(data.project.otherFiles.entries())
        };
        await backend.put(
          'bcf',
          wrapEnvelope({
            project: serializableProject,
            activeTopicGuid: data.activeTopicGuid
          })
        );
        return true;
      } catch {
        return false;
      }
    },

    /** Whether it was stored. */
    async saveClashPrefs(data: PersistedClashPrefs): Promise<boolean> {
      try {
        await backend.put('clash', wrapEnvelope(data));
        return true;
      } catch {
        return false;
      }
    },

    async saveUiPrefs(data: PersistedUiPrefs): Promise<void> {
      try {
        await backend.put('ui', wrapEnvelope(data));
      } catch {
        // Ignore quota / private-mode storage errors
      }
    },

    /** Whether it was stored. */
    async saveSelectionSets(data: PersistedSelectionSetsData): Promise<boolean> {
      try {
        await backend.put('selectionSets', wrapEnvelope(data));
        return true;
      } catch {
        return false;
      }
    },

    /** Whether it was stored. */
    async saveSchedule4d(data: PersistedSchedule4dData): Promise<boolean> {
      try {
        await backend.put('schedule4d', wrapEnvelope(data));
        return true;
      } catch {
        return false;
      }
    },

    /** Apart from `loadAll`, which also runs to count what is stored: a price bank takes tens of MB. */
    async loadBudget(): Promise<PersistedBudgetData | null> {
      try {
        return sanitizeBudgetPayload(await backend.get('budget'));
      } catch {
        return null;
      }
    },

    /** Whether it was stored. Null forgets the budget. */
    async saveBudget(data: PersistedBudgetData | null): Promise<boolean> {
      try {
        await (data ? backend.put('budget', wrapEnvelope(data)) : backend.delete('budget'));
        return true;
      } catch {
        return false;
      }
    },

    /** Never rejects: a scene that cannot be read is no scene. */
    async loadScene(): Promise<PersistedScene | null> {
      try {
        return sanitizeScene(unwrapEnvelope(await backend.get('scene')));
      } catch {
        return null;
      }
    },

    async saveScene(scene: PersistedScene): Promise<void> {
      await backend.put('scene', wrapEnvelope(scene));
    },

    async loadFile(modelId: string): Promise<File | null> {
      const file = await backend.get(`file:${modelId}`);
      return file instanceof File ? file : null;
    },

    /** The browser copies the bytes to its disk without reading them into the page's memory. */
    async saveFile(modelId: string, file: File): Promise<void> {
      if (!askedToPersist) {
        askedToPersist = true;
        // Otherwise the browser may drop it all when the disk fills up.
        void navigator.storage?.persist?.().catch(() => false);
      }
      await backend.put(`file:${modelId}`, file);
    },

    /** Drops the files of every model that is not in `keep`. */
    async pruneFiles(keep: ReadonlySet<string>): Promise<void> {
      for (const key of await backend.keys()) {
        if (key.startsWith('file:') && !keep.has(key.slice(5))) await backend.delete(key as SessionRecordKey);
      }
    },

    async getSummary(): Promise<SessionSummary> {
      if (!backend.available) {
        return {
          available: false,
          modelsCount: 0,
          viewsCount: 0,
          bcfTopicsCount: 0,
          selectionSetsCount: 0,
          hasClashPrefs: false,
          hasUiPrefs: false,
          hasWork: false
        };
      }
      const [loaded, scene, keys] = await Promise.all([this.loadAll(), this.loadScene(), backend.keys()]);
      return {
        available: true,
        modelsCount: scene?.models.length ?? 0,
        viewsCount: loaded.views?.savedViews.length ?? 0,
        bcfTopicsCount: loaded.bcf?.project.topics.length ?? 0,
        selectionSetsCount: loaded.selectionSets?.sets.length ?? 0,
        hasClashPrefs: loaded.clash !== null,
        hasUiPrefs: loaded.ui !== null,
        hasWork: Boolean(loaded.schedule4d?.schedule) || keys.includes('budget')
      };
    },

    async clearAll(): Promise<void> {
      try {
        await backend.clear();
      } catch {
        // Ignore storage errors
      }
    }
  };
}

export type SessionPersistence = ReturnType<typeof createSessionPersistence>;

export const sessionPersistence: SessionPersistence = createSessionPersistence(
  typeof indexedDB !== 'undefined' ? createIndexedDbBackend() : createMemorySessionBackend(false)
);
