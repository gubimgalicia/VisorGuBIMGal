import { createStore } from './createStore';
import type {
  CoordinateReference,
  GeoreferenceSettings,
  ModelId,
  ModelRecord
} from '../../domain/models/ModelRecord';
import {
  definesScene,
  effectiveOwnReference,
  placeInScene,
  type ScenePlacement
} from '../../domain/coordinates/scenePlacement';
import type { SpatialTree } from '../../domain/kernel/KernelPort';
import type { ElementBoxes } from '../../domain/kernel/elementBoxes';
import type { ElementBatchMeta } from '../../infrastructure/export/gltfExport';
import {
  createFailedModelRecord,
  markModelCrashed,
  upsertModelRecord,
  type ModelFileSource
} from '../viewer/modelRetry';

export interface ModelsState {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
}

function initialModelsState(): ModelsState {
  return {
    models: [],
    spatialTrees: {}
  };
}

/**
 * Federated models store (U0).
 * Keeps lightweight `File`/`Blob` handles and GLB batch metadata in sidecar Maps
 * so reactive snapshots stay small and serializable.
 */
export function createModelsStore() {
  const store = createStore<ModelsState>(initialModelsState);
  const sources = new Map<ModelId, ModelFileSource>();
  const batchMetaByModel = new Map<ModelId, Map<number, ElementBatchMeta>>();
  const boxesByModel = new Map<ModelId, ElementBoxes>();
  /** The models drawn in the scene's coordinates. All hold the same `localToMap`: the scene's. */
  const sceneReferences = new Map<ModelId, CoordinateReference>();
  /** Those of a session being restored, whose reference model may load late or no longer be there. */
  let restoredScene: CoordinateReference | undefined;

  return {
    ...store,

    setSource(modelId: ModelId, source: ModelFileSource): void {
      sources.set(modelId, source);
    },

    getSource(modelId: ModelId): ModelFileSource | undefined {
      return sources.get(modelId);
    },

    setBatchMeta(modelId: ModelId, meta: Map<number, ElementBatchMeta>): void {
      batchMetaByModel.set(modelId, meta);
    },

    getBatchMeta(modelId: ModelId): Map<number, ElementBatchMeta> | undefined {
      return batchMetaByModel.get(modelId);
    },

    /** Each element's box, gathered while the model streamed in (`accumulateElementBoxes`). */
    setElementBoxes(modelId: ModelId, boxes: ElementBoxes): void {
      boxesByModel.set(modelId, boxes);
    },

    getElementBoxes(modelId: ModelId): ElementBoxes | undefined {
      return boxesByModel.get(modelId);
    },

    /**
     * Decides where a just opened model goes. Runs at once, so two loads side by side cannot both
     * become the reference. Removing the reference model leaves the others where they are.
     */
    placeModel(modelId: ModelId, file: CoordinateReference, settings: GeoreferenceSettings): ScenePlacement {
      sceneReferences.delete(modelId);
      const [scene = restoredScene] = sceneReferences.values();
      const placed = placeInScene(scene, effectiveOwnReference(file, settings), settings.enabled);
      if (definesScene(placed.status)) sceneReferences.set(modelId, placed.reference);
      return placed;
    },

    /** The next model placed becomes the reference. The caller loads the others again. */
    forgetScene(): void {
      sceneReferences.clear();
      restoredScene = undefined;
    },

    getSceneReference(): CoordinateReference | undefined {
      const [scene = restoredScene] = sceneReferences.values();
      return scene;
    },

    /** Lists the models of a saved session before they load, in their order and with their settings. */
    restoreModels(records: readonly ModelRecord[], scene: CoordinateReference | undefined): void {
      restoredScene = scene;
      store.setState((prev) => ({ ...prev, models: [...records, ...prev.models] }));
    },

    setGeoreferenceSettings(modelId: ModelId, settings: GeoreferenceSettings): void {
      store.setState((prev) => ({
        ...prev,
        models: prev.models.map((m) =>
          m.id === modelId && m.georeference ? { ...m, georeference: { ...m.georeference, settings } } : m
        )
      }));
    },

    upsertModel(record: ModelRecord): void {
      store.setState((prev) => ({
        ...prev,
        models: upsertModelRecord(prev.models, record)
      }));
    },

    recordLoadFailure(modelId: ModelId, source: { name: string; size: number }, message: string): void {
      sceneReferences.delete(modelId);
      store.setState((prev) => {
        const existing = prev.models.find((m) => m.id === modelId);
        const failed = createFailedModelRecord(modelId, source, message, existing);
        return {
          ...prev,
          models: upsertModelRecord(prev.models, failed)
        };
      });
    },

    markCrashed(modelId: ModelId, message: string): void {
      store.setState((prev) => ({
        ...prev,
        models: markModelCrashed(prev.models, modelId, message)
      }));
    },

    setSpatialTree(modelId: ModelId, tree: SpatialTree): void {
      store.setState((prev) => ({
        ...prev,
        spatialTrees: { ...prev.spatialTrees, [modelId]: tree }
      }));
    },

    setModelVisibility(modelId: ModelId, visible: boolean): void {
      store.setState((prev) => ({
        ...prev,
        models: prev.models.map((m) => (m.id === modelId ? { ...m, visible } : m))
      }));
    },

    toggleModelVisibility(modelId: ModelId): boolean | null {
      const current = store.getState().models.find((m) => m.id === modelId);
      if (!current) return null;
      const next = !current.visible;
      store.setState((prev) => ({
        ...prev,
        models: prev.models.map((m) => (m.id === modelId ? { ...m, visible: next } : m))
      }));
      return next;
    },

    applyVisibilities(visibilities: ReadonlyMap<ModelId, boolean>): void {
      store.setState((prev) => ({
        ...prev,
        models: prev.models.map((m) => {
          const next = visibilities.get(m.id);
          return next === undefined || next === m.visible ? m : { ...m, visible: next };
        })
      }));
    },

    removeModel(modelId: ModelId): void {
      sources.delete(modelId);
      batchMetaByModel.delete(modelId);
      boxesByModel.delete(modelId);
      sceneReferences.delete(modelId);
      if (store.getState().models.every((m) => m.id === modelId)) restoredScene = undefined;
      store.setState((prev) => {
        const nextTrees = { ...prev.spatialTrees };
        delete nextTrees[modelId];
        return {
          models: prev.models.filter((m) => m.id !== modelId),
          spatialTrees: nextTrees
        };
      });
    },

    clearAll(): void {
      sources.clear();
      batchMetaByModel.clear();
      boxesByModel.clear();
      sceneReferences.clear();
      restoredScene = undefined;
      store.reset();
    }
  };
}

export type ModelsStore = ReturnType<typeof createModelsStore>;

export const modelsStore = createModelsStore();
