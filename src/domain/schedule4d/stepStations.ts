import type { BoundAlignment } from '../alignment/landXml';
import type { ModelId } from '../models/ModelRecord';
import type { StepStations } from './timeLocation';
import type { StepMatchesMap } from './types';

/** Axis-aligned box in model coordinates: min x, y, z, max x, y, z. */
type Box = ArrayLike<number>;

/** How far past an end of the alignment, along it, something still counts as being on it. */
const END_TOLERANCE_M = 1;

export type ElementSpans = Map<number, { from: number; to: number } | null>;

/**
 * Stations that an element covers, from the plan corners of its box. Null when all of it lies past
 * an end of the alignment: the nearest station is then the end itself, where the element is not.
 */
function spanOfBox(box: Box, alignment: BoundAlignment): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  for (const [x, y] of [[box[0], box[1]], [box[3], box[1]], [box[3], box[4]], [box[0], box[4]]]) {
    const p = alignment.projectLocal(x, y);
    if (!Number.isFinite(p.station)) continue;
    const past = Math.sqrt(Math.max(0, p.distance ** 2 - p.signedOffset ** 2));
    if (p.clamped && past > END_TOLERANCE_M) continue;
    from = Math.min(from, p.station);
    to = Math.max(to, p.station);
  }
  return from <= to ? { from, to } : null;
}

/**
 * Stretch of the alignment where each task works: the union of its elements. Tasks without elements
 * on the alignment are left out. `spansOf` gives a cache per model, since projecting is the slow part.
 */
export function stationsOfSteps(
  matches: StepMatchesMap,
  alignmentOf: (modelId: ModelId) => BoundAlignment | undefined,
  boxesOf: (modelId: ModelId) => { get(expressId: number): Box | undefined } | undefined,
  spansOf: (modelId: ModelId) => ElementSpans
): StepStations {
  const stations: StepStations = {};
  for (const [stepId, byModel] of Object.entries(matches)) {
    let from = Infinity;
    let to = -Infinity;
    for (const [modelId, ids] of Object.entries(byModel)) {
      const alignment = alignmentOf(modelId);
      const boxes = boxesOf(modelId);
      if (!alignment || !boxes) continue;
      const spans = spansOf(modelId);
      for (const id of ids) {
        let span = spans.get(id);
        if (span === undefined) {
          const box = boxes.get(id);
          span = box ? spanOfBox(box, alignment) : null;
          spans.set(id, span);
        }
        if (!span) continue;
        from = Math.min(from, span.from);
        to = Math.max(to, span.to);
      }
    }
    if (from <= to) stations[stepId] = { from, to };
  }
  return stations;
}
