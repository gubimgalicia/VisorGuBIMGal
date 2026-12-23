import { t } from '../../shared/i18n';
import type { ElementDetails } from '../kernel/KernelPort';
import type { ElementRef } from '../models/ModelRecord';
import {
  ConstructabilityAuditCancelled,
  collectMetaCatalog,
  type ConstructabilityAuditContext
} from './constructability';
import {
  craneCanLift,
  estimateElementWeightKg,
  FOUNDATION_CLASSES,
  maxElementWeightKg,
  MOBILE_CRANE_CLASSES,
  mobileCraneOfClass,
  resolveConstructionMethod,
  type MobileCraneClass
} from './constructabilityDefaults';
import type { Aabb6, IssueElementMeta, MobileCraneSpec, SiteEquipment } from './constructabilityTypes';

/** Most positions to suggest. Past this, the site needs a planner, not a suggestion. */
const MAX_CRANES = 12;
/** Share of the chart to use: the rest is for the hook block, slings and spreader beam. */
const MAX_UTILISATION = 0.9;
/** Below this, being wrong about the weight changes no crane, so its mesh is not read. */
const LIGHT_KG = 1000;
/** Lifts closer than this are planned as one, with the worst weight and height of them. */
const MERGE_M = 2;
/** Free space around the outriggers. */
const SETBACK_M = 1.5;
/** Height the carrier and the turning superstructure take up. */
const CARRIER_HEIGHT_M = 4;
/** A larger box says little about where its element is: a curved deck fills a fraction of its own. */
const TRUSTED_FOOTPRINT_M2 = 400;
const DETAILS_BATCH = 64;

/** One position to lift to. */
export interface CraneLift {
  center: [number, number];
  topZ: number;
  weightKg: number;
  /** Elements it stands for. */
  count: number;
}

export interface CranePlan {
  cranes: MobileCraneSpec[];
  /** Precast elements considered. */
  lifts: number;
  /** Those no suggested crane can lift: too heavy, or out of reach from any free position. */
  uncovered: number;
}

/** Ground level next to a point: the top of the foundations nearest to it, or the model's base. */
export function groundLevelAt(x: number, y: number, foundations: readonly Aabb6[], fallbackZ: number): number {
  let nearest = Infinity;
  const distances = foundations.map((b) => {
    const d = Math.hypot(Math.max(b[0] - x, 0, x - b[3]), Math.max(b[1] - y, 0, y - b[4]));
    nearest = Math.min(nearest, d);
    return d;
  });
  let top = -Infinity;
  // Piles reach lower than the cap over them, so take the highest of those around.
  foundations.forEach((b, i) => {
    if (distances[i] <= nearest + 5) top = Math.max(top, b[5]);
  });
  return Number.isFinite(top) ? top : fallbackZ;
}

interface Position {
  base: [number, number, number];
  /** For each lift, the smallest class able to do it, or -1. */
  classFor: Int8Array;
}

interface Choice {
  position: Position;
  /** Index in `MOBILE_CRANE_CLASSES`. */
  cls: number;
}

/** The position and size that do the most pending lifts for their cost; of equals, the closest. */
function bestNextCrane(
  positions: readonly Position[],
  lifts: readonly CraneLift[],
  covered: Uint8Array
): Choice | null {
  let best: Choice | null = null;
  let bestScore = 0;
  let bestDistance = Infinity;
  for (const position of positions) {
    const gain = new Array<number>(MOBILE_CRANE_CLASSES.length).fill(0);
    let distance = 0;
    let done = 0;
    for (let i = 0; i < lifts.length; i++) {
      const k = position.classFor[i];
      if (k < 0 || covered[i]) continue;
      gain[k] += lifts[i].count;
      done += lifts[i].count;
      distance += lifts[i].count * distanceTo(position.base, lifts[i]);
    }
    if (done === 0) continue;
    distance /= done;
    let sum = 0;
    for (let k = 0; k < gain.length; k++) {
      sum += gain[k];
      if (sum === 0) continue;
      const score = sum / MOBILE_CRANE_CLASSES[k].cost;
      if (score > bestScore + 1e-9 || (score > bestScore - 1e-9 && distance < bestDistance)) {
        best = { position, cls: k };
        bestScore = score;
        bestDistance = distance;
      }
    }
  }
  return best;
}

const NO_ID = { id: '', name: '' };

/**
 * Finds few positions, with small mobile cranes, that together do every lift: weighted greedy set cover over
 * a grid of free positions, then each crane is shrunk to what is left for it to do.
 */
export function planMobileCranes(
  lifts: readonly CraneLift[],
  boxes: readonly Aabb6[],
  foundations: readonly Aabb6[],
  existing: readonly SiteEquipment[]
): { cranes: MobileCraneSpec[]; uncovered: number } {
  const total = lifts.reduce((sum, l) => sum + l.count, 0);
  if (lifts.length === 0) return { cranes: [], uncovered: 0 };

  const fallbackZ = boxes.reduce((z, b) => Math.min(z, b[2]), Infinity);
  const reach = 40;
  const minX = Math.min(...lifts.map((l) => l.center[0])) - reach;
  const maxX = Math.max(...lifts.map((l) => l.center[0])) + reach;
  const minY = Math.min(...lifts.map((l) => l.center[1])) - reach;
  const maxY = Math.max(...lifts.map((l) => l.center[1])) + reach;
  const step = Math.max(2.5, Math.sqrt(((maxX - minX) * (maxY - minY)) / 4000));
  const largest = MOBILE_CRANE_CLASSES[MOBILE_CRANE_CLASSES.length - 1];

  const positions: Position[] = [];
  for (let x = minX; x <= maxX; x += step) {
    for (let y = minY; y <= maxY; y += step) {
      const z = groundLevelAt(x, y, foundations, Number.isFinite(fallbackZ) ? fallbackZ : 0);
      const half = largest.outriggerSpanM / 2 + SETBACK_M;
      const blocked = boxes.some((b) => {
        if (x < b[0] - half || x > b[3] + half || y < b[1] - half || y > b[4] + half) return false;
        // Not where something stands, nor under what is going to be lifted overhead.
        const small = (b[3] - b[0]) * (b[4] - b[1]) <= TRUSTED_FOOTPRINT_M2;
        return b[5] > z + 0.05 && (small || b[2] < z + CARRIER_HEIGHT_M);
      });
      if (blocked) continue;
      const base: [number, number, number] = [round2(x), round2(y), round2(z)];
      const cranes = MOBILE_CRANE_CLASSES.map((c) => mobileCraneOfClass(c, NO_ID, base));
      const classFor = new Int8Array(lifts.length).fill(-1);
      let useful = false;
      lifts.forEach((lift, i) => {
        const k = cranes.findIndex((crane) => canDo(crane, lift));
        classFor[i] = k;
        if (k >= 0) useful = true;
      });
      if (useful) positions.push({ base, classFor });
    }
  }

  const covered = new Uint8Array(lifts.length);
  let chosen: Choice[] = [];
  // Dropping a crane that later ones made unnecessary frees its place for another.
  for (let round = 0; round < MAX_CRANES; round++) {
    while (chosen.length < MAX_CRANES) {
      const next = bestNextCrane(positions, lifts, covered);
      if (!next) break;
      chosen.push(next);
      for (let i = 0; i < lifts.length; i++) if (does(next, i)) covered[i] = 1;
    }
    const before = chosen.length;
    for (let c = chosen.length - 1; c >= 0; c--) {
      const others = chosen.filter((_, i) => i !== c);
      const needed = lifts.some((_, i) => covered[i] && !others.some((o) => does(o, i)));
      if (!needed) chosen = others;
    }
    if (chosen.length === before) break;
  }
  // Each lift goes to the nearest crane able to do it, as in the audit; then shrink the cranes.
  const need = chosen.map(() => 0);
  lifts.forEach((lift, i) => {
    let owner = -1;
    chosen.forEach((o, c) => {
      if (!does(o, i)) return;
      if (owner < 0 || distanceTo(o.position.base, lift) < distanceTo(chosen[owner].position.base, lift)) owner = c;
    });
    if (owner >= 0) need[owner] = Math.max(need[owner], chosen[owner].position.classFor[i]);
  });

  const taken = new Set(existing.map((e) => e.id));
  let number = 0;
  const cranes = chosen
    .map((o, c) => ({ base: o.position.base, cls: MOBILE_CRANE_CLASSES[need[c]] }))
    .sort((a, b) => a.base[0] - b.base[0] || a.base[1] - b.base[1])
    .map(({ base, cls }) => {
      do number++;
      while (taken.has(`MC${number}`));
      return mobileCraneOfClass(cls, { id: `MC${number}`, name: craneName(number, cls) }, base);
    });
  const done = lifts.reduce((sum, l, i) => sum + (covered[i] ? l.count : 0), 0);
  return { cranes, uncovered: total - done };
}

const does = (o: Choice, i: number): boolean =>
  o.position.classFor[i] >= 0 && o.position.classFor[i] <= o.cls;

const round2 = (v: number): number => Math.round(v * 100) / 100;

const distanceTo = (base: readonly number[], lift: CraneLift): number =>
  Math.hypot(lift.center[0] - base[0], lift.center[1] - base[1]);

const canDo = (crane: MobileCraneSpec, lift: CraneLift): boolean =>
  craneCanLift(crane, lift.center, lift.topZ, lift.weightKg / MAX_UTILISATION);

const craneName = (number: number, cls: MobileCraneClass): string =>
  `${t('constructability.addMobileCraneBtn')} ${number} (${cls.ratedT} t)`;

/** Suggests mobile cranes for every precast element of the schedule. */
export async function suggestMobileCranes(ctx: ConstructabilityAuditContext): Promise<CranePlan> {
  const { metaByKey } = collectMetaCatalog(ctx.models, ctx.spatialTrees, ctx.elementBoxesByModel);
  const byElement = new Map<string, { meta: IssueElementMeta; ref: ElementRef; stepIndex: number }>();
  ctx.schedule.steps.forEach((step, stepIndex) => {
    if (step.kind === 'demolish') return;
    for (const [modelId, ids] of Object.entries(ctx.stepMatches[step.id] ?? {})) {
      for (const expressId of ids) {
        const key = `${modelId}:${expressId}`;
        const meta = metaByKey.get(key);
        if (meta) byElement.set(key, { meta, ref: meta.ref, stepIndex });
      }
    }
  });

  const cells = new Map<string, CraneLift>();
  let count = 0;
  const entries = [...byElement.values()];
  for (let from = 0; from < entries.length; from += DETAILS_BATCH) {
    if (ctx.isCancelled?.()) throw new ConstructabilityAuditCancelled();
    await Promise.all(
      entries.slice(from, from + DETAILS_BATCH).map(async ({ meta, ref, stepIndex }) => {
        const details: ElementDetails | null = await ctx.kernel.getElementDetails(ref).catch(() => null);
        const step = ctx.schedule.steps[stepIndex];
        const { method } = resolveConstructionMethod(
          meta.type,
          meta.name,
          step.install,
          ctx.schedule.default_method,
          details
        );
        if (method !== 'precast') return;
        const most = maxElementWeightKg(meta.type, meta.box, details);
        const measured =
          most > LIGHT_KG && ctx.measureVolumeM3 ? await ctx.measureVolumeM3(ref).catch(() => null) : null;
        const weightKg = estimateElementWeightKg(meta.type, meta.box, details, measured) ?? most;
        const center: [number, number] = [(meta.box[0] + meta.box[3]) / 2, (meta.box[1] + meta.box[4]) / 2];
        count++;
        // Heavy and light lifts stay apart: a crane too small for one may do for the others.
        const band = Math.floor(Math.log2(Math.max(weightKg, LIGHT_KG)));
        const key = `${Math.round(center[0] / MERGE_M)}:${Math.round(center[1] / MERGE_M)}:${band}`;
        const cell = cells.get(key);
        if (!cell) {
          cells.set(key, { center, topZ: meta.box[5], weightKg, count: 1 });
        } else {
          cell.topZ = Math.max(cell.topZ, meta.box[5]);
          cell.weightKg = Math.max(cell.weightKg, weightKg);
          cell.count++;
        }
      })
    );
  }
  if (ctx.isCancelled?.()) throw new ConstructabilityAuditCancelled();

  const all = [...metaByKey.values()];
  const foundations = all.filter((m) => FOUNDATION_CLASSES.has(m.type.toLowerCase())).map((m) => m.box);
  const plan = planMobileCranes(
    [...cells.values()],
    all.map((m) => m.box),
    foundations,
    ctx.schedule.site_equipment ?? []
  );
  return { ...plan, lifts: count };
}
