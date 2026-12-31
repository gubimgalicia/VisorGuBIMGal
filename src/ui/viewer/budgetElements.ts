import type { ElementSnapshot } from '../../domain/compare/modelDiff';
import { codesOf, isCodeProperty, leavesOf, type CostLinks } from '../../domain/cost/costLinks';
import type { OpenElements } from '../../domain/cost/costTasks';
import type { BudgetItem } from '../../domain/cost/types';
import type { ColorSchemeResult } from '../../domain/display/displayTypes';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ModelId } from '../../domain/models/ModelRecord';
import type { ScheduleStep, StepMatchesMap } from '../../domain/schedule4d/types';
import { hexToPackedRgba } from '../../domain/selection/selectionSets';

/** How to find the elements of a model from what a budget says of them. */
export interface ModelElements {
  byGuid: ReadonlyMap<string, number>;
  /** From the `BC3` property. */
  byCode: ReadonlyMap<string, readonly number[]>;
}

export function indexElements(snapshots: readonly ElementSnapshot[]): ModelElements {
  const byGuid = new Map<string, number>();
  const byCode = new Map<string, number[]>();
  for (const { globalId, expressId, properties } of snapshots) {
    if (globalId) byGuid.set(globalId.trim(), expressId);
    const codes = new Set<string>();
    for (const [key, value] of Object.entries(properties)) {
      if (isCodeProperty(key.slice(key.lastIndexOf('.') + 1))) for (const code of codesOf(value)) codes.add(code);
    }
    for (const code of codes) {
      const ids = byCode.get(code);
      if (ids) ids.push(expressId);
      else byCode.set(code, [expressId]);
    }
  }
  return { byGuid, byCode };
}

/** Indexes each model once, when it is first needed. Another tree is another load of the model. */
export function createElementIndex(kernel: Pick<KernelPort, 'getElementSnapshots'>) {
  const known = new Map<ModelId, { tree: SpatialTree | null; elements: Promise<ModelElements> }>();
  return async (
    models: ReadonlyArray<{ id: ModelId; tree: SpatialTree | null }>
  ): Promise<Map<ModelId, ModelElements>> => {
    const open = new Set(models.map((m) => m.id));
    for (const id of known.keys()) if (!open.has(id)) known.delete(id);
    const found = await Promise.all(
      models.map(async ({ id, tree }) => {
        let entry = known.get(id);
        if (!entry || entry.tree !== tree) {
          entry = { tree, elements: kernel.getElementSnapshots(id).then(indexElements) };
          known.set(id, entry);
        }
        try {
          return [id, await entry.elements] as const;
        } catch (err) {
          // Not kept: the next time it is tried again.
          if (known.get(id) === entry) known.delete(id);
          throw err;
        }
      })
    );
    return new Map(found);
  };
}

/** The elements of an item, or of all the items of a chapter, in the open models. */
export interface ItemElements {
  itemId: string;
  matches: Record<ModelId, number[]>;
  found: number;
  /** Elements that the budget names and no open model has. */
  missing: number;
  /** Some were found only by their `BC3` property, so the budget does not say how much each one measures. */
  byProperty: boolean;
}

export function elementsOfItem(
  item: BudgetItem,
  links: CostLinks,
  models: ReadonlyMap<ModelId, ModelElements>,
  hidden: ReadonlySet<ModelId> = new Set()
): ItemElements {
  const matches = new Map<ModelId, Set<number>>();
  const add = (modelId: ModelId, expressId: number) => {
    const ids = matches.get(modelId);
    if (ids) ids.add(expressId);
    else matches.set(modelId, new Set([expressId]));
  };
  // As in the plan, the same GUID in two open models belongs to the last one. But not to one that is not seen.
  const all = [...models].reverse();
  const newestFirst = [...all.filter(([id]) => !hidden.has(id)), ...all.filter(([id]) => hidden.has(id))];
  const missing = new Set<string>();
  let byProperty = false;
  const guidsOf = new Map<ModelId, Map<number, string>>();
  const guidOf = (modelId: ModelId, { byGuid }: ModelElements, expressId: number): string | undefined => {
    let names = guidsOf.get(modelId);
    if (!names) guidsOf.set(modelId, (names = new Map([...byGuid].map(([guid, id]) => [id, guid]))));
    return names.get(expressId);
  };
  for (const leaf of leavesOf(item)) {
    let any = false;
    for (const guid of links.guids.get(leaf.id) ?? []) {
      const model = newestFirst.find(([, elements]) => elements.byGuid.has(guid));
      if (model) {
        add(model[0], model[1].byGuid.get(guid)!);
        any = true;
      } else missing.add(guid);
    }
    if (any) continue;
    // A model exported again may have other GUIDs. The property is still there.
    const seen = new Set<string>();
    for (const [modelId, elements] of newestFirst) {
      for (const expressId of elements.byCode.get(leaf.code) ?? []) {
        const guid = guidOf(modelId, elements, expressId);
        if (guid !== undefined && seen.has(guid)) continue;
        if (guid !== undefined) seen.add(guid);
        add(modelId, expressId);
        byProperty = true;
      }
    }
  }
  return {
    itemId: item.id,
    matches: Object.fromEntries([...matches].map(([id, ids]) => [id, [...ids]])),
    found: [...matches.values()].reduce((sum, ids) => sum + ids.size, 0),
    missing: missing.size,
    byProperty
  };
}

/** The GUIDs of the elements of each task: those it names, and those found by its set, class or property. */
export function elementsOfSteps(
  steps: readonly Pick<ScheduleStep, 'id' | 'ifc_guids'>[],
  stepMatches: StepMatchesMap,
  models: ReadonlyMap<ModelId, ModelElements>
): { byStep: Map<string, Set<string>>; open: OpenElements } {
  const guidOf = new Map<ModelId, Map<number, string>>();
  const guids = new Set<string>();
  const byCode = new Map<string, string[]>();
  for (const [id, elements] of models) {
    const names = new Map([...elements.byGuid].map(([guid, expressId]) => [expressId, guid]));
    guidOf.set(id, names);
    for (const guid of names.values()) guids.add(guid);
    for (const [code, ids] of elements.byCode) {
      const named = ids.flatMap((expressId) => names.get(expressId) ?? []);
      byCode.set(code, [...(byCode.get(code) ?? []), ...named]);
    }
  }
  const byStep = new Map(
    steps.map((step) => {
      const own = new Set(step.ifc_guids.map((g) => g.trim()));
      for (const [modelId, ids] of Object.entries(stepMatches[step.id] ?? {})) {
        for (const expressId of ids) {
          const guid = guidOf.get(modelId)?.get(expressId);
          if (guid) own.add(guid);
        }
      }
      return [step.id, own] as const;
    })
  );
  return { byStep, open: { guids, byCode } };
}

const ITEM_HEX = '#f59e0b';

/** Paints the elements of the item and leaves the rest as they are. */
export function itemColors(elements: ItemElements, label: string): ColorSchemeResult {
  const rgba = hexToPackedRgba(ITEM_HEX);
  return {
    legend: [{ label, hex: ITEM_HEX, rgba, count: elements.found }],
    colorsByModel: new Map(
      Object.entries(elements.matches).map(([id, ids]) => [id, new Map(ids.map((expressId) => [expressId, rgba]))])
    )
  };
}
