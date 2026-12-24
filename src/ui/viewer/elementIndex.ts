import type { SpatialTree } from '../../domain/kernel/KernelPort';
import { elementsAt, type ElementBoxes } from '../../domain/kernel/elementBoxes';
import { WELD_TOLERANCE } from '../../domain/measure/edgeChain';
import type { ModelId } from '../../domain/models/ModelRecord';
import type { NeighbourLookup } from './MeasureController';

/** What the spatial tree says about one element. */
export interface ElementEntry {
  type: string;
  name?: string;
}

/** Every element of a spatial tree, by expressId, with its IFC class and name. */
export function elementEntries(tree: SpatialTree | undefined): Map<number, ElementEntry> {
  const entries = new Map<number, ElementEntry>();
  const stack = tree ? [tree.root] : [];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const element of node.elements) {
      if (!entries.has(element.expressId)) entries.set(element.expressId, { type: element.type, name: element.name });
    }
    stack.push(...node.children);
  }
  return entries;
}

interface ModelIndex {
  entries: Map<number, ElementEntry>;
  byType: Map<string, number[]>;
}

/**
 * The chain tool's neighbour lookup: elements of the same model and the same IFC class as the
 * one clicked whose box holds the point. The class keeps a girder's edge out of the bars inside
 * it; an element the tree does not list may continue into any element.
 */
export function createNeighbourLookup(
  getBoxes: (modelId: ModelId) => ElementBoxes | undefined,
  getTree: (modelId: ModelId) => SpatialTree | undefined
): NeighbourLookup {
  const indexes = new WeakMap<SpatialTree, ModelIndex>();
  const indexOf = (tree: SpatialTree | undefined): ModelIndex | null => {
    if (!tree) return null;
    let index = indexes.get(tree);
    if (!index) {
      const entries = elementEntries(tree);
      const byType = new Map<string, number[]>();
      for (const [expressId, { type }] of entries) {
        const list = byType.get(type);
        if (list) list.push(expressId);
        else byType.set(type, [expressId]);
      }
      index = { entries, byType };
      indexes.set(tree, index);
    }
    return index;
  };
  return (ref, point) => {
    const boxes = getBoxes(ref.modelId);
    if (!boxes) return [];
    const index = indexOf(getTree(ref.modelId));
    const type = index?.entries.get(ref.expressId)?.type;
    const candidates = type ? index!.byType.get(type) ?? [] : boxes.keys();
    return elementsAt(boxes, point, WELD_TOLERANCE, candidates)
      .filter((expressId) => expressId !== ref.expressId)
      .map((expressId) => ({ modelId: ref.modelId, expressId }));
  };
}
