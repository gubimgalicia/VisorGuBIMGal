import { queuedRecord, type PersistedModel, type PersistedScene } from '../../domain/session/persistedScene';
import type { CameraPose } from '../../domain/kernel/RendererPort';
import type { ElementRef, ModelId } from '../../domain/models/ModelRecord';
import type { SessionPersistence } from '../../infrastructure/storage/sessionDb';
import type { ModelFileSource } from '../viewer/modelRetry';
import type { MeasureController } from '../viewer/MeasureController';
import { t } from '../i18n';
import type { AlignmentStore } from './alignmentStore';
import type { DisplayStore } from './displayStore';
import type { ModelsStore } from './modelsStore';
import type { Schedule4dStore } from './schedule4dStore';
import type { SectionStore } from './sectionStore';
import type { SelectionStore } from './selectionStore';

export interface SceneSessionDeps {
  persistence: Pick<
    SessionPersistence,
    'available' | 'loadScene' | 'saveScene' | 'loadFile' | 'saveFile' | 'pruneFiles'
  >;
  models: ModelsStore;
  display: DisplayStore;
  section: SectionStore;
  selection: SelectionStore;
  alignments: AlignmentStore;
  schedule4d: Schedule4dStore;
  measure: Pick<MeasureController, 'getState' | 'subscribe' | 'restore'>;
  getCamera(): CameraPose | null;
  setCamera(pose: CameraPose): void;
  /** Opens the file as that model. Never rejects: a failure shows on the model's card. */
  load(source: ModelFileSource, modelId: ModelId): Promise<unknown>;
  select(ref: ElementRef): Promise<void>;
  /** Desktop: remembers a file by an id that `openKept` takes in a later run. */
  keepFile?(source: ModelFileSource): Promise<string | null>;
  openKept?(grantId: string): Promise<ModelFileSource | null>;
  /** Tells the user that a model will not be there after a reload. */
  onNotKept(fileName: string): void;
}

const LOCK_NAME = 'visor-gubim-scene';
/** Set while models are being restored: still there at the next start, the tab died doing it. */
const RESTORING_KEY = 'visor-gubim-restoring';
const SAVE_DELAY_MS = 300;

/**
 * One tab at a time keeps the scene: two would overwrite each other's models. A reload waits for
 * the page it replaces to let go; another tab goes on without.
 */
function holdScene(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.locks) return Promise.resolve(true);
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const signal = AbortSignal.timeout(entry?.type === 'reload' ? 3000 : 300);
  return new Promise((resolve) => {
    navigator.locks
      .request(LOCK_NAME, { signal }, () => {
        resolve(true);
        // Held until the page goes.
        return new Promise(() => {});
      })
      .catch(() => resolve(false));
  });
}

const restoringMark = {
  isSet: (): boolean => {
    try {
      return localStorage.getItem(RESTORING_KEY) !== null;
    } catch {
      return false;
    }
  },
  set: (on: boolean): void => {
    try {
      if (on) localStorage.setItem(RESTORING_KEY, '1');
      else localStorage.removeItem(RESTORING_KEY);
    } catch {
      // Without storage a restore that kills the tab is tried again: nothing to do about it.
    }
  }
};

/**
 * Keeps the open models and the state of the viewer in this browser, and puts them back when the
 * page loads again. See docs/18.
 */
export function createSceneSession(deps: SceneSessionDeps) {
  const { persistence, models, display, section, selection, alignments, schedule4d, measure } = deps;
  /** What each kept model was last stored from. No source: it is kept but its file did not open. */
  const kept = new Map<ModelId, { source?: ModelFileSource; grantId?: string }>();
  const refused = new WeakSet<ModelFileSource>();
  let url: string | null = null;
  let active = false;
  /** Nothing was restored and nothing opened yet: an earlier scene in storage stays as it is. */
  let untouched = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> | null = null;
  let again = false;
  let lastSaved: unknown[] = [];
  let lastFiles: string | null = null;
  let askedToPersist = false;

  /** Everything the scene is made of. Stores replace what changes, so identity tells. */
  const parts = (): unknown[] => {
    const { displayRule, colorByMode, colorByPropName } = display.getState();
    const { entries, activeId } = alignments.getState();
    return [
      models.getState().models,
      displayRule,
      colorByMode,
      colorByPropName,
      section.getState().section,
      selection.getState().selectedRef,
      entries,
      activeId,
      measure.getState().measurements,
      schedule4d.getState().enabled,
      JSON.stringify(deps.getCamera())
    ];
  };

  const capture = (): PersistedScene => {
    const { displayRule, colorByMode, colorByPropName } = display.getState();
    const { entries, activeId } = alignments.getState();
    return {
      url,
      models: models.getState().models.flatMap((model): PersistedModel[] => {
        const file = kept.get(model.id);
        if (!file) return [];
        return [
          {
            id: model.id,
            fileName: model.fileName,
            fileSize: model.fileSize,
            visible: model.visible,
            ...(model.georeference ? { settings: model.georeference.settings } : {}),
            ...(file.grantId ? { grantId: file.grantId } : {})
          }
        ];
      }),
      reference: models.getSceneReference(),
      camera: deps.getCamera(),
      displayRule,
      colorByMode,
      colorByPropName,
      section: section.getState().section,
      selectedRef: selection.getState().selectedRef,
      measurements: [...measure.getState().measurements],
      schedule4dEnabled: schedule4d.getState().enabled,
      alignments: entries.filter((e) => e.source !== 'ifc'),
      ifcAlignments: entries.flatMap(({ modelId, expressId, visible, id }) =>
        modelId !== undefined && expressId !== undefined
          ? [{ modelId, expressId, visible, active: id === activeId }]
          : []
      ),
      activeAlignmentId: activeId
    };
  };

  /** Stores a model's file, or the shell's id for it. A model that cannot be kept is told once. */
  const keep = async (id: ModelId, source: ModelFileSource): Promise<void> => {
    if (kept.get(id)?.source === source || refused.has(source)) return;
    try {
      if (source instanceof File) {
        if (!askedToPersist) {
          askedToPersist = true;
          // Otherwise the browser may drop it all when the disk fills up.
          void navigator.storage?.persist?.().catch(() => false);
        }
        await persistence.saveFile(id, source);
        kept.set(id, { source });
        return;
      }
      const grantId = await deps.keepFile?.(source);
      if (!grantId) throw new Error('The file cannot be opened again');
      kept.set(id, { source, grantId });
    } catch (err) {
      console.warn(`Not kept for the next session: ${source.name}`, err);
      refused.add(source);
      kept.delete(id);
      deps.onNotKept(source.name);
    }
  };

  const save = async (): Promise<void> => {
    for (const { id } of models.getState().models) {
      const source = models.getSource(id);
      if (source) await keep(id, source);
    }
    if (!active) return;
    lastSaved = parts();
    const scene = capture();
    await persistence.saveScene(scene);
    // After the scene, so one cut short never lists a file already gone.
    const files = scene.models.filter((m) => !m.grantId).map((m) => m.id);
    if (files.join() === lastFiles) return;
    await persistence.pruneFiles(new Set(files));
    lastFiles = files.join();
    const open = new Set(scene.models.map((m) => m.id));
    for (const id of [...kept.keys()]) if (!open.has(id)) kept.delete(id);
  };

  const flush = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!active) return;
    if (untouched && models.getState().models.length === 0 && alignments.getState().entries.length === 0) return;
    untouched = false;
    const now = parts();
    if (now.every((part, i) => part === lastSaved[i])) return;
    if (saving) {
      again = true;
      return;
    }
    saving = save()
      .catch((err) => console.warn('The scene could not be saved', err))
      .finally(() => {
        saving = null;
        if (again) {
          again = false;
          changed();
        }
      });
  };

  /** Something may have changed, or a frame was drawn. */
  const changed = (): void => {
    if (active && timer === null) timer = setTimeout(flush, SAVE_DELAY_MS);
  };

  const openSaved = async (model: PersistedModel): Promise<ModelFileSource | null> => {
    try {
      return model.grantId ? ((await deps.openKept?.(model.grantId)) ?? null) : await persistence.loadFile(model.id);
    } catch {
      return null;
    }
  };

  const restore = async (scene: PersistedScene): Promise<void> => {
    const tabDied = restoringMark.isSet();
    const files = await Promise.all(scene.models.map(openSaved));
    models.restoreModels(scene.models.map(queuedRecord), scene.reference);
    display.setDisplayRule(scene.displayRule);
    display.setColorByPropName(scene.colorByPropName);
    display.changeColorByMode(scene.colorByMode);
    section.setSection(scene.section);
    measure.restore(scene.measurements);
    alignments.restore(scene.alignments, scene.activeAlignmentId);

    restoringMark.set(true);
    let framed = false;
    for (const [i, { id, grantId, fileName, fileSize }] of scene.models.entries()) {
      const stillListed = (): boolean => models.getState().models.some((m) => m.id === id);
      if (!stillListed()) continue;
      const source = files[i];
      if (!source) {
        // On the desktop the file may be back next time: on a drive not connected now, for example.
        if (grantId) kept.set(id, { grantId });
        models.recordLoadFailure(id, { name: fileName, size: fileSize }, t('session.fileMissing'));
        continue;
      }
      kept.set(id, { source, ...(grantId ? { grantId } : {}) });
      models.setSource(id, source);
      if (tabDied) {
        models.recordLoadFailure(id, source, t('session.restoreStopped'));
        continue;
      }
      await deps.load(source, id);
      // The first model drawn is framed on its own; from here on the camera is the user's.
      if (!framed && scene.camera && models.getState().models.some((m) => m.id === id && m.status === 'ready')) {
        framed = true;
        deps.setCamera(scene.camera);
      }
    }
    restoringMark.set(false);

    alignments.restoreIfcState(scene.ifcAlignments);
    if (scene.schedule4dEnabled && schedule4d.getState().schedule) schedule4d.setEnabled(true);
    const ref = scene.selectedRef;
    const isReady = models.getState().models.some((m) => m.id === ref?.modelId && m.status === 'ready');
    if (ref && isReady && !selection.getState().selectedRef) await deps.select(ref);
  };

  const onPageHide = (): void => {
    // The user's own reload in the middle of a restore is not a tab that died.
    restoringMark.set(false);
    flush();
  };
  const onVisibility = (): void => {
    if (document.visibilityState === 'hidden') flush();
  };
  const stops: (() => void)[] = [];

  return {
    changed,

    /**
     * Puts the saved scene back, unless the page was opened for something else: by a link to
     * another model, or with files (`fresh`). True when it did. From then on changes are saved.
     */
    async start(link: string | null, fresh: boolean): Promise<boolean> {
      if (!persistence.available || !(await holdScene())) return false;
      window.addEventListener('pagehide', onPageHide);
      document.addEventListener('visibilitychange', onVisibility);
      url = link;
      const scene = fresh ? null : await persistence.loadScene();
      const mine = scene !== null && (link === null || scene.url === link);
      const holds = mine && scene.models.length + scene.alignments.length > 0;
      if (holds) {
        url = scene.url;
        untouched = false;
        try {
          await restore(scene);
        } catch (err) {
          restoringMark.set(false);
          console.error('The saved scene could not be restored', err);
        }
      }
      active = true;
      stops.push(
        ...[models, display, section, selection, alignments, schedule4d, measure].map((s) => s.subscribe(changed))
      );
      changed();
      return holds;
    },

    /** Before storage is emptied, once the models are closed: nothing of them is written again. */
    async forget(): Promise<void> {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      again = false;
      await saving;
      kept.clear();
      lastSaved = [];
      lastFiles = null;
      url = null;
      untouched = true;
    },

    stop(): void {
      flush();
      active = false;
      for (const stop of stops.splice(0)) stop();
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
    }
  };
}

export type SceneSession = ReturnType<typeof createSceneSession>;
