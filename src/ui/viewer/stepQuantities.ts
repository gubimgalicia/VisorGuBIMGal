import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import { tallyQuantities, type ElementMeasure, type StepQuantities } from '../../domain/schedule4d/quantityDuration';
import type { StepMatchesMap } from '../../domain/schedule4d/types';
import { collectQtoRows, type QtoElementRow } from './qtoEngine';

export interface MeasureStepsOptions {
  stepIds: readonly string[];
  stepMatches: StepMatchesMap;
  models: readonly ModelRecord[];
  spatialTrees: Readonly<Record<ModelId, SpatialTree | undefined>>;
  kernel: Pick<KernelPort, 'getElementDetails' | 'elementMesh'>;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

function elementMeasure(row: QtoElementRow): ElementMeasure {
  const noVolume = row.qaStatus === 'open-mesh' || row.qaStatus === 'no-geometry';
  return {
    volume: noVolume ? undefined : row.volume,
    area: row.usableArea,
    length: row.usableLength,
    doubtfulVolume: row.qaStatus === 'divergence' || row.qaStatus === 'rejected'
  };
}

/** Quantities of the elements linked to each task. An element of several tasks is measured once. */
export async function measureSteps(options: MeasureStepsOptions): Promise<Record<string, StepQuantities>> {
  const { stepIds, stepMatches, spatialTrees, kernel, onProgress, signal } = options;
  // The QTO table leaves hidden models out, but hiding a model does not take its work off the plan.
  const models = options.models.filter((m) => m.status === 'ready').map((m) => ({ ...m, visible: true }));
  const wanted = new Map<ModelId, Set<number>>(models.map((m) => [m.id, new Set<number>()]));
  for (const id of stepIds) {
    for (const [modelId, ids] of Object.entries(stepMatches[id] ?? {})) {
      for (const expressId of ids) wanted.get(modelId)?.add(expressId);
    }
  }
  const rows = await collectQtoRows({
    models,
    spatialTrees,
    kernel,
    allowedByModel: Object.fromEntries([...wanted].map(([id, ids]) => [id, [...ids]])),
    onProgress,
    signal
  });
  const byModel = new Map<ModelId, Map<number, ElementMeasure>>(models.map((m) => [m.id, new Map()]));
  for (const row of rows) byModel.get(row.modelId)?.set(row.expressId, elementMeasure(row));

  return Object.fromEntries(
    stepIds.map((id) => {
      let linked = 0;
      const elements: ElementMeasure[] = [];
      for (const [modelId, ids] of Object.entries(stepMatches[id] ?? {})) {
        const measures = byModel.get(modelId);
        if (!measures) continue;
        for (const expressId of new Set(ids)) {
          linked++;
          const measure = measures.get(expressId);
          if (measure) elements.push(measure);
        }
      }
      return [id, tallyQuantities(linked, elements)];
    })
  );
}
