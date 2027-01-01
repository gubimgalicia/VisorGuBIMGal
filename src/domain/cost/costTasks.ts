import type { ScheduleStep, StepCostLink } from '../schedule4d/types';
import type { BudgetAmounts } from './amounts';
import { leavesOf, type CostLinks } from './costLinks';
import { roundTo } from './measurement';
import type { Budget, BudgetItem } from './types';

type Step = Pick<ScheduleStep, 'id' | 'kind' | 'cost_links'>;

/** Parts smaller than this are the noise of adding fractions, not work left. */
const NOISE = 1e-9;

export interface TaskCost {
  itemId: string;
  stepId: string;
  /** Part of the item, 0 to 1. */
  share: number;
  amount: number;
}

/** How the money of the budget is spread over the tasks of the plan. */
export interface CostAllocation {
  byStep: ReadonlyMap<string, readonly TaskCost[]>;
  byItem: ReadonlyMap<string, readonly TaskCost[]>;
  /**
   * Part in the plan of each item and chapter that costs something, 0 to 1. In a chapter each item weighs
   * its amount without the sign: a deduction left out would make it more than all.
   */
  parts: ReadonlyMap<string, number>;
  /** Items with some part in no task. */
  pending: ReadonlySet<string>;
  /** `linked + unlinked` is always `total`, the PEM of the budget. */
  linked: number;
  unlinked: number;
  total: number;
  /** Links of the plan to items that this budget does not have. */
  stale: number;
}

/**
 * The shares of an item never count for more than the whole: if a file says so, they are all reduced
 * alike. What no task has is `unlinked`, so no money is counted twice or lost.
 */
export function allocateCost(budget: Budget, amounts: BudgetAmounts, steps: readonly Step[]): CostAllocation {
  const shares = new Map<string, Map<string, number>>();
  for (const item of leavesOf(budget.root)) shares.set(item.id, new Map());
  let stale = 0;
  for (const step of steps) {
    for (const { item_id, share } of step.cost_links ?? []) {
      const tasks = shares.get(item_id);
      if (tasks) tasks.set(step.id, (tasks.get(step.id) ?? 0) + share);
      else stale++;
    }
  }

  const byStep = new Map<string, TaskCost[]>();
  const byItem = new Map<string, TaskCost[]>();
  const parts = new Map<string, number>();
  const pending = new Set<string>();
  let sum = 0;
  /** What the item weighs in its chapter, and how much of it is in the plan. */
  const visit = (item: BudgetItem): { all: number; planned: number } => {
    const weight = { all: 0, planned: 0 };
    if (item.chapter) {
      for (const child of item.children) {
        const { all, planned } = visit(child);
        weight.all += all;
        weight.planned += planned;
      }
      if (weight.all > 0) parts.set(item.id, weight.planned / weight.all);
    } else {
      const tasks = shares.get(item.id)!;
      const all = [...tasks.values()].reduce((a, b) => a + b, 0);
      if (all < 1 - NOISE) pending.add(item.id);
      const amount = amounts.items.get(item.id)?.amount ?? 0;
      const costs = [...tasks].map(([stepId, share]): TaskCost => {
        const part = all > 1 ? share / all : share;
        return { itemId: item.id, stepId, share: part, amount: part * amount };
      });
      if (costs.length > 0) byItem.set(item.id, costs);
      for (const cost of costs) {
        sum += cost.amount;
        const others = byStep.get(cost.stepId);
        if (others) others.push(cost);
        else byStep.set(cost.stepId, [cost]);
      }
      // An item may cost nothing yet and have its tasks.
      const part = Math.min(1, all);
      if (amount !== 0 || costs.length > 0) parts.set(item.id, part);
      weight.all = Math.abs(amount);
      weight.planned = weight.all * part;
    }
    return weight;
  };
  const { amount: decimals } = budget.decimals;
  const total = amounts.pem;
  visit(budget.root);
  // With every item in the plan there is nothing left, whatever the chapters were rounded to.
  const linked = shares.size > 0 && pending.size === 0 ? total : roundTo(sum, decimals);
  return { byStep, byItem, parts, pending, linked, unlinked: roundTo(total - linked, decimals), total, stale };
}

/** New `cost_links` of the tasks that change. */
export type CostLinkChanges = ReadonlyMap<string, readonly StepCostLink[]>;

/** Gives a task that part of an item, or none with 0. The other tasks keep theirs, so it may get less. */
export function withShare(steps: readonly Step[], itemId: string, stepId: string, share: number): CostLinkChanges {
  const step = steps.find((s) => s.id === stepId);
  if (!step) return new Map();
  let others = 0;
  for (const s of steps) {
    if (s.id !== stepId) for (const l of s.cost_links ?? []) if (l.item_id === itemId) others += l.share;
  }
  const links = step.cost_links ?? [];
  const now = links.reduce((sum, l) => (l.item_id === itemId ? sum + l.share : sum), 0);
  // A plan from another program may share out more than the whole: what the task has cannot grow, but it stays.
  const room = Math.max(1 - others, now);
  const wanted = Number.isFinite(share) ? share : 0;
  if (wanted > NOISE && room <= NOISE) return new Map();
  const next = Math.min(wanted, room);
  const at = links.findIndex((l) => l.item_id === itemId);
  const kept = links.filter((l) => l.item_id !== itemId);
  if (next > NOISE) kept.splice(at < 0 ? kept.length : at, 0, { item_id: itemId, share: next });
  return new Map([[stepId, kept]]);
}

/** Takes away the links to items that the budget does not have. */
export function withoutStale(budget: Budget, steps: readonly Step[]): CostLinkChanges {
  const known = new Set(leavesOf(budget.root).map((item) => item.id));
  const changes = new Map<string, StepCostLink[]>();
  for (const { id, cost_links = [] } of steps) {
    const kept = cost_links.filter((l) => known.has(l.item_id));
    if (kept.length < cost_links.length) changes.set(id, kept);
  }
  return changes;
}

/** The elements of the open models, for the items whose GUIDs are in none of them. */
export interface OpenElements {
  guids: ReadonlySet<string>;
  /** GUIDs by the code in their `BC3` property. */
  byCode: ReadonlyMap<string, readonly string[]>;
}

export interface CostProposal {
  changes: CostLinkChanges;
  /** Items that get some task. */
  linked: string[];
  /** Items with elements in several tasks, where only the user knows which one has the cost. */
  doubtful: string[];
}

/**
 * Shares the items that have no task yet among those that build their elements, by what the budget measures
 * of each element. Items linked before stay as they are.
 *
 * An element in several tasks goes to the only one that builds it (demolishing it is another cost), and to
 * none if there are more. The `BC3` property gives no quantities: it only serves when one task has them all.
 */
export function proposeCostLinks(
  budget: Budget,
  links: CostLinks,
  steps: readonly Step[],
  elementsOf: ReadonlyMap<string, ReadonlySet<string>>,
  open: OpenElements
): CostProposal {
  const tasksOf = new Map<string, Step[]>();
  const taken = new Set<string>();
  for (const step of steps) {
    for (const { item_id } of step.cost_links ?? []) taken.add(item_id);
    for (const guid of elementsOf.get(step.id) ?? []) {
      const tasks = tasksOf.get(guid);
      if (tasks) tasks.push(step);
      else tasksOf.set(guid, [step]);
    }
  }
  /** Null: more than one could be. */
  const taskOf = (guid: string): string | null | undefined => {
    const tasks = tasksOf.get(guid);
    if (!tasks || tasks.length === 1) return tasks?.[0].id;
    const builders = tasks.filter((s) => s.kind === 'construct');
    return builders.length === 1 ? builders[0].id : null;
  };

  const added = new Map<string, StepCostLink[]>();
  const linked: string[] = [];
  const doubtful: string[] = [];
  for (const item of leavesOf(budget.root)) {
    if (taken.has(item.id)) continue;
    const parts = new Map<string, number>();
    let doubt = false;
    const guids = links.guids.get(item.id) ?? [];
    for (const guid of guids) {
      const task = taskOf(guid);
      if (task === null) doubt = true;
      if (!task) continue;
      const share = links.byGuid.get(guid)?.find((s) => s.item === item)?.share;
      if (share == null) doubt = true;
      else parts.set(task, (parts.get(task) ?? 0) + share);
    }
    if (parts.size === 0 && !doubt && !guids.some((g) => open.guids.has(g))) {
      const named = open.byCode.get(item.code) ?? [];
      const tasks = new Set(named.map(taskOf));
      const [only] = tasks;
      const sameCode = links.byCode.get(item.code)?.length ?? 0;
      if (tasks.size === 1 && only && sameCode === 1) parts.set(only, 1);
      else doubt = [...tasks].some((task) => task !== undefined);
    }
    // Deductions may leave a task with less than nothing, and another with more than all.
    const positive = [...parts].filter(([, share]) => share > NOISE);
    const sum = positive.reduce((total, [, share]) => total + share, 0);
    for (const [stepId, share] of positive) {
      const link = { item_id: item.id, share: sum > 1 - NOISE ? share / sum : share };
      const others = added.get(stepId);
      if (others) others.push(link);
      else added.set(stepId, [link]);
    }
    if (positive.length > 0) linked.push(item.id);
    if (doubt) doubtful.push(item.id);
  }
  const before = new Map(steps.map((s) => [s.id, s.cost_links ?? []]));
  return {
    changes: new Map([...added].map(([id, extra]) => [id, [...before.get(id)!, ...extra]])),
    linked,
    doubtful
  };
}
