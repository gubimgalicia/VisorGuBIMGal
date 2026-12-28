import type { ScheduleStep } from './types';
import { buildWbsTree, WBS_SEPARATOR, wbsParts, type WbsNode } from './wbs';

/** What moves in the outline: some steps, or one group with everything inside. */
export type WbsSource = { kind: 'steps'; ids: ReadonlySet<string> } | { kind: 'group'; path: string };

/** Where it goes. A null `path` is the top level, which holds only groups. */
export type WbsPlace =
  | { at: 'before' | 'after'; stepId: string }
  | { at: 'before'; path: string }
  | { at: 'start' | 'end'; path: string | null };

export type WbsMove = 'up' | 'down' | 'indent' | 'outdent';

export interface WbsMoveResult {
  steps: ScheduleStep[];
  /** New path of a moved group. */
  path?: string;
}

interface Node {
  name: string;
  step?: ScheduleStep;
  parent: Node | null;
  children: Node[];
}

const isGroup = (node: Node) => !node.step;
const holdsSteps = (node: Node): boolean => Boolean(node.step) || node.children.some(holdsSteps);

function pathOf(node: Node): string {
  const parts: string[] = [];
  for (let n: Node | null = node; n?.parent; n = n.parent) parts.unshift(n.name);
  return parts.filter(Boolean).join(WBS_SEPARATOR);
}

/** Mutable copy of the outline, with every node by key: steps by id, groups by path. */
function openTree(steps: readonly ScheduleStep[]) {
  const root: Node = { name: '', parent: null, children: [] };
  const stepNodes = new Map<string, Node>();
  const groupNodes = new Map<string, Node>();
  const add = (source: WbsNode, parent: Node) => {
    const node: Node = { name: '', parent, children: [] };
    parent.children.push(node);
    if (source.kind === 'step') {
      node.step = source.step;
      stepNodes.set(source.step.id, node);
      return;
    }
    node.name = source.name;
    groupNodes.set(source.path, node);
    for (const child of source.children) add(child, node);
  };
  for (const group of buildWbsTree(steps)) add(group, root);
  return { root, stepNodes, groupNodes };
}

/** Steps in outline order: read again, they give this same tree. */
function closeTree(root: Node): ScheduleStep[] {
  const steps: ScheduleStep[] = [];
  const visit = (node: Node) => {
    for (const child of node.children) {
      if (!child.step) visit(child);
      else {
        const phase = pathOf(node);
        const same = wbsParts(child.step.phase).join(WBS_SEPARATOR) === phase;
        steps.push(same ? child.step : { ...child.step, phase });
      }
    }
  };
  visit(root);
  return steps;
}

function insert(node: Node, parent: Node, index: number): void {
  // Two groups with one path would become one: the newcomer gets a number.
  if (isGroup(node)) {
    const taken = new Set(parent.children.filter((n) => isGroup(n) && holdsSteps(n)).map((n) => n.name));
    const base = node.name;
    for (let n = 2; taken.has(node.name); n++) node.name = `${base} (${n})`;
  }
  node.parent = parent;
  parent.children.splice(index, 0, node);
}

function detach(node: Node): void {
  const siblings = node.parent!.children;
  siblings.splice(siblings.indexOf(node), 1);
}

type Tree = ReturnType<typeof openTree>;

/** Moving nodes in outline order. Steps without a phase cannot move as a group: they have no name. */
function movers(tree: Tree, source: WbsSource): Node[] {
  if (source.kind === 'group') {
    const group = source.path ? tree.groupNodes.get(source.path) : undefined;
    return group ? [group] : [];
  }
  return [...tree.stepNodes.values()].filter((n) => source.ids.has(n.step!.id));
}

function finish(before: ScheduleStep[], tree: Tree, moved: readonly Node[]): WbsMoveResult | null {
  const steps = closeTree(tree.root);
  if (steps.every((s, i) => s === before[i])) return null;
  return { steps, ...(isGroup(moved[0]) ? { path: pathOf(moved[0]) } : {}) };
}

/** Puts steps or a group in a place of the outline. Null when it cannot go there or nothing changes. */
export function placeInWbs(
  steps: readonly ScheduleStep[],
  source: WbsSource,
  place: WbsPlace
): WbsMoveResult | null {
  const tree = openTree(steps);
  const before = closeTree(tree.root);
  const moving = movers(tree, source);
  if (moving.length === 0) return null;
  const groups = source.kind === 'group';

  let parent: Node | undefined;
  let index = 0;
  if ('stepId' in place) {
    const anchor = tree.stepNodes.get(place.stepId);
    if (!anchor) return null;
    parent = anchor.parent!;
    index = parent.children.indexOf(anchor) + (place.at === 'after' ? 1 : 0);
  } else if (place.at === 'before') {
    const anchor = tree.groupNodes.get(place.path);
    if (!anchor) return null;
    parent = anchor.parent!;
    index = parent.children.indexOf(anchor);
  } else {
    parent = place.path === null ? tree.root : tree.groupNodes.get(place.path);
    if (!parent) return null;
    index = place.at === 'start' ? 0 : parent.children.length;
  }
  if (!groups && parent === tree.root) {
    // Steps need a group: the one just above the gap, or the first.
    const above: Node | undefined = tree.root.children[index - 1];
    parent = above ?? tree.root.children[0];
    index = above ? parent.children.length : 0;
  }
  // The steps without a phase form a nameless group, which cannot have subgroups.
  if (groups && parent !== tree.root && !parent.name) return null;
  for (let n: Node | null = parent; n; n = n.parent) if (n === moving[0]) return null;

  // Holds the gap while the moving nodes leave, since some may come from the same group.
  const gap: Node = { name: '', parent, children: [] };
  parent.children.splice(index, 0, gap);
  moving.forEach(detach);
  for (const node of moving) insert(node, parent, parent.children.indexOf(gap));
  detach(gap);
  return finish(before, tree, moving);
}

/**
 * Moves steps or a group one place among its siblings, into the group just above (`indent`), or out
 * to follow its own group (`outdent`). Null when there is nowhere to go.
 */
export function moveInWbs(steps: readonly ScheduleStep[], source: WbsSource, move: WbsMove): WbsMoveResult | null {
  const tree = openTree(steps);
  const before = closeTree(tree.root);
  const moving = movers(tree, source);
  if (moving.length === 0) return null;
  const chosen = new Set(moving);

  if (move === 'up' || move === 'down') {
    for (const parent of new Set(moving.map((n) => n.parent!))) {
      const list = move === 'up' ? parent.children : [...parent.children].reverse();
      for (let i = 1; i < list.length; i++) {
        if (chosen.has(list[i]) && !chosen.has(list[i - 1])) [list[i - 1], list[i]] = [list[i], list[i - 1]];
      }
      parent.children = move === 'up' ? list : list.reverse();
    }
    return finish(before, tree, moving);
  }

  /** Last node put after each group, so that several keep their order. */
  const lastAfter = new Map<Node, Node>();
  for (const node of moving) {
    const parent = node.parent!;
    if (move === 'indent') {
      const above = parent.children.slice(0, parent.children.indexOf(node)).reverse();
      const target = above.find((n) => isGroup(n) && n.name && !chosen.has(n));
      if (!target) continue;
      detach(node);
      insert(node, target, target.children.length);
    } else {
      const outer = parent.parent;
      if (!outer || (outer === tree.root && node.step)) continue;
      detach(node);
      insert(node, outer, outer.children.indexOf(lastAfter.get(parent) ?? parent) + 1);
      lastAfter.set(parent, node);
    }
  }
  return finish(before, tree, moving);
}
