import type { ResolvedScheduleResult } from './schedule';
import { explainStart, type StartDriver } from './scheduleDrivers';
import { normalizeStepLinks, type ScheduleStep } from './types';

export interface FloatPath {
  /** 1 = the path driving the target finish. */
  rank: number;
  /** Ordered from first task to last task in this path. */
  stepIds: string[];
  /** Schedule days this path can slip without reaching the path it flows into. 0 on rank 1. */
  slackDays: number;
}

interface PendingLink {
  predId: string;
  slackDays: number;
  predOrder: number;
  succOrder: number;
}

function comparePending(a: PendingLink, b: PendingLink): number {
  return (
    a.slackDays - b.slackDays ||
    a.predOrder - b.predOrder ||
    a.succOrder - b.succOrder
  );
}

/** Minimal binary min-heap so multi-path extraction stays O((V + E) log E) on 2,000+ tasks. */
class PendingHeap {
  private readonly items: PendingLink[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: PendingLink): void {
    const arr = this.items;
    arr.push(item);
    let i = arr.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (comparePending(arr[i], arr[p]) >= 0) break;
      const tmp = arr[i];
      arr[i] = arr[p];
      arr[p] = tmp;
      i = p;
    }
  }

  pop(): PendingLink | undefined {
    const arr = this.items;
    if (arr.length === 0) return undefined;
    const top = arr[0];
    const last = arr.pop()!;
    if (arr.length > 0) {
      arr[0] = last;
      let i = 0;
      const n = arr.length;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && comparePending(arr[l], arr[smallest]) < 0) smallest = l;
        if (r < n && comparePending(arr[r], arr[smallest]) < 0) smallest = r;
        if (smallest === i) break;
        const tmp = arr[i];
        arr[i] = arr[smallest];
        arr[smallest] = tmp;
        i = smallest;
      }
    }
    return top;
  }
}

/**
 * Picks the default target task: the non-cyclic task finishing last.
 * When a task and its trailing finish milestone share the same exclusive `end_date`, the
 * downstream sink wins; independent ties break by plan order.
 */
function pickDefaultTarget(
  validSteps: readonly ScheduleStep[],
  validIdSet: ReadonlySet<string>
): string | null {
  if (validSteps.length === 0) return null;
  let maxEnd = validSteps[0].end_date;
  for (let i = 1; i < validSteps.length; i++) {
    if (validSteps[i].end_date > maxEnd) maxEnd = validSteps[i].end_date;
  }

  const latest = validSteps.filter((s) => s.end_date === maxEnd);
  if (latest.length === 1) return latest[0].id;

  const latestIds = new Set(latest.map((s) => s.id));
  const feedsAnotherLatest = new Set<string>();
  for (const s of latest) {
    for (const link of normalizeStepLinks(s)) {
      if (link.pred_id !== s.id && validIdSet.has(link.pred_id) && latestIds.has(link.pred_id)) {
        feedsAnotherLatest.add(link.pred_id);
      }
    }
  }

  for (const s of latest) {
    if (!feedsAnotherLatest.has(s.id)) return s.id;
  }
  return latest[0].id;
}

/**
 * Extracts ranked critical and near-critical paths leading into `options.targetId` (default: the
 * task finishing last). Uses `explainStart` from G6; each task appears in at most one path, and
 * ties are broken deterministically by plan order.
 */
export function criticalPaths(
  resolved: ResolvedScheduleResult,
  options?: { targetId?: string; maxPaths?: number }
): FloatPath[] {
  const maxPaths = options?.maxPaths ?? 5;
  if (!Number.isFinite(maxPaths) || maxPaths <= 0) return [];

  const steps = resolved.schedule.steps;
  if (steps.length === 0) return [];

  const cyclicSet = new Set(resolved.cyclicStepIds);
  const orderIndex = new Map<string, number>();
  const validSteps: ScheduleStep[] = [];
  const validIdSet = new Set<string>();

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    orderIndex.set(s.id, i);
    if (!cyclicSet.has(s.id)) {
      validSteps.push(s);
      validIdSet.add(s.id);
    }
  }
  if (validSteps.length === 0) return [];

  const targetId =
    options?.targetId !== undefined
      ? validIdSet.has(options.targetId)
        ? options.targetId
        : null
      : pickDefaultTarget(validSteps, validIdSet);

  if (!targetId) return [];

  const included = new Set<string>();
  const pending = new PendingHeap();
  const paths: FloatPath[] = [];

  const tracePath = (seedId: string, slackDays: number): void => {
    const revChain: string[] = [];
    let curId: string | null = seedId;

    while (curId !== null && !included.has(curId)) {
      included.add(curId);
      revChain.push(curId);

      const exp = explainStart(resolved, curId);
      if (!exp) break;

      const curOrder = orderIndex.get(curId) ?? Infinity;
      const drivingLinks = exp.drivers.filter(
        (d): d is Extract<StartDriver, { kind: 'link' }> => d.kind === 'link'
      );

      let chosenPredId: string | null = null;
      let chosenPredOrder = Infinity;
      for (const d of drivingLinks) {
        const pid = d.link.pred_id;
        if (included.has(pid)) continue;
        const ord = orderIndex.get(pid) ?? Infinity;
        if (ord < chosenPredOrder) {
          chosenPredOrder = ord;
          chosenPredId = pid;
        }
      }

      // Unchosen tied driving links remain candidates with 0 slack into this task.
      for (const d of drivingLinks) {
        const pid = d.link.pred_id;
        if (pid === chosenPredId || included.has(pid)) continue;
        pending.push({
          predId: pid,
          slackDays: 0,
          predOrder: orderIndex.get(pid) ?? Infinity,
          succOrder: curOrder
        });
      }

      for (const sl of exp.slackLinks) {
        const pid = sl.link.pred_id;
        if (included.has(pid)) continue;
        pending.push({
          predId: pid,
          slackDays: sl.slackDays,
          predOrder: orderIndex.get(pid) ?? Infinity,
          succOrder: curOrder
        });
      }

      curId = chosenPredId;
    }

    if (revChain.length > 0) {
      revChain.reverse();
      paths.push({
        rank: paths.length + 1,
        stepIds: revChain,
        slackDays
      });
    }
  };

  // Path 1: follow driving links backwards from the target.
  tracePath(targetId, 0);

  // Subsequent paths: start from the pending link with least slack flowing into an included task.
  while (paths.length < maxPaths && pending.size > 0) {
    const next = pending.pop()!;
    if (included.has(next.predId)) continue;
    tracePath(next.predId, next.slackDays);
  }

  return paths;
}
