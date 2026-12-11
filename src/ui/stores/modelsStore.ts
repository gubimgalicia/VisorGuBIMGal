import { createStore } from './createStore';
import type { ModelId, ModelRecord } from '../../domain/models/ModelRecord';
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

    upsertModel(record: ModelRecord): void {
      store.setState((prev) => ({
        ...prev,
        models: upsertModelRecord(prev.models, record)
      }));
    },

    recordLoadFailure(modelId: ModelId, source: { name: string; size: number }, message: string): void {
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
      store.reset();
    }
  };
}

export type ModelsStore = ReturnType<typeof createModelsStore>;

export const modelsStore = createModelsStore();
