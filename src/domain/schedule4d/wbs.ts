import type { ScheduleStep } from './types';

/**
 * Work breakdown structure. A step keeps its place as the path in `phase` ("Tower A / Floor 1"),
 * so schedules with plain phases, and the JSON and CSV formats, work unchanged.
 */
export const WBS_SEPARATOR = ' / ';

export interface WbsStepNode {
  kind: 'step';
  /** Outline number, e.g. `1.2.3`. */
  code: string;
  step: ScheduleStep;
}

export interface WbsGroup {
  kind: 'group';
  code: string;
  /** Full path; empty for steps without a phase. */
  path: string;
  /** Last part of the path. */
  name: string;
  /** 1 for the top level. */
  level: number;
  children: WbsNode[];
  /** Every step inside, at any depth. */
  steps: ScheduleStep[];
}

export type WbsNode = WbsGroup | WbsStepNode;

/** Parts of a phase path. Only a slash between spaces separates levels ("Walls/slabs" is one). */
export function wbsParts(phase: string): string[] {
  return phase.split(/\s+\/\s+/).map((p) => p.trim()).filter(Boolean);
}

/** A name from another program as one level: a separator inside it must not split it. */
export function wbsPartFromName(name: string): string {
  return name.trim().replace(/\s+\/\s+/g, '/');
}

/** Groups in order of first appearance, each with its steps and subgroups in that same order. */
export function buildWbsTree(steps: readonly ScheduleStep[]): WbsGroup[] {
  const roots: WbsGroup[] = [];
  const byPath = new Map<string, WbsGroup>();
  const groupFor = (parts: string[]): WbsGroup => {
    const path = parts.join(WBS_SEPARATOR);
    const known = byPath.get(path);
    if (known) return known;
    const parent = parts.length > 1 ? groupFor(parts.slice(0, -1)) : null;
    const siblings: WbsNode[] = parent ? parent.children : roots;
    const group: WbsGroup = {
      kind: 'group',
      code: `${parent ? `${parent.code}.` : ''}${siblings.length + 1}`,
      path,
      name: parts[parts.length - 1] ?? '',
      level: Math.max(1, parts.length),
      children: [],
      steps: []
    };
    siblings.push(group);
    byPath.set(path, group);
    return group;
  };
  for (const step of steps) {
    const parts = wbsParts(step.phase);
    const group = groupFor(parts);
    group.children.push({ kind: 'step', code: `${group.code}.${group.children.length + 1}`, step });
    group.steps.push(step);
    for (let depth = parts.length - 1; depth > 0; depth--) groupFor(parts.slice(0, depth)).steps.push(step);
  }
  return roots;
}

/** Renames a group and so every path under it. Returns the same array when nothing changes. */
export function renameWbsGroup(steps: ScheduleStep[], path: string, name: string): ScheduleStep[] {
  const renamed = wbsParts(name);
  const parts = wbsParts(path);
  if (renamed.length === 0) return steps;
  const next = [...parts.slice(0, -1), ...renamed];
  if (next.join(WBS_SEPARATOR) === parts.join(WBS_SEPARATOR)) return steps;
  return steps.map((step) => {
    const own = wbsParts(step.phase);
    const inside = parts.length === 0 ? own.length === 0 : parts.every((part, i) => own[i] === part);
    return inside ? { ...step, phase: [...next, ...own.slice(parts.length)].join(WBS_SEPARATOR) } : step;
  });
}
