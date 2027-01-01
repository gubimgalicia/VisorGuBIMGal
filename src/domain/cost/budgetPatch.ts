import { diffExtras, withRows, type ExtraRow } from './budgetExtras';
import { conceptOf, type Budget, type BudgetItem, type Concept } from './types';

/** How the names of the items change: what they were called and what they are called now. */
export interface IdChange {
  /** Null: it is no longer in the budget. */
  moved: ReadonlyMap<string, string | null>;
  /** Items that were not there before. */
  added: readonly string[];
}

/** The way back. */
export function inverseIds({ moved, added }: IdChange): IdChange {
  const back = new Map<string, string | null>(added.map((id) => [id, null]));
  const gone: string[] = [];
  for (const [from, to] of moved) {
    if (to === null) gone.push(from);
    else back.set(to, from);
  }
  return { moved: back, added: gone };
}

/** Values by item, with the names of now. What belonged to an item that is gone goes to `lost`. */
export function renamedKeys<T>(values: Readonly<Record<string, T>>, { moved }: IdChange, lost?: Record<string, T>): Record<string, T> {
  const entries = Object.entries(values);
  if (!entries.some(([id]) => moved.has(id))) return values;
  const kept: Array<[string, T]> = [];
  for (const [id, value] of entries) {
    const now = moved.has(id) ? moved.get(id)! : id;
    if (now !== null) kept.push([now, value]);
    else if (lost) lost[id] = value;
  }
  return Object.fromEntries(kept);
}

/** A piece of the tree: one of the other budget, as it was, or one that is not in it. */
type TreePatch = { same: string } | { item: Omit<BudgetItem, 'children'>; children: TreePatch[] };

/**
 * What takes a budget to another one that comes from it. It is plain data: it goes to the other tabs, to the
 * budget window and to the session, where the file itself is never changed.
 */
export interface BudgetPatch {
  fields: Partial<Omit<Budget, 'root' | 'concepts' | 'extras'>>;
  /** Only the fields that change, with null for those that go. A whole concept that goes is null. */
  concepts: Array<[key: string, change: Record<string, unknown> | null]>;
  /** Null when the tree is the same. */
  tree: TreePatch | null;
  /** What the file has no place for. Absent when it is the same. */
  extras?: ExtraRow[];
}

/** The budget says the same as before, as far as its file goes. */
export const isOnlyExtras = ({ fields, concepts, tree }: BudgetPatch): boolean =>
  tree === null && concepts.length === 0 && Object.keys(fields).length === 0;

/** `changed`: the keys of the only concepts that may differ, when they are known. */
export function diffBudgets(before: Budget, after: Budget, changed?: Iterable<string>): BudgetPatch {
  const { root, concepts, ...rest } = after;
  const fields = Object.fromEntries(
    [...new Set([...Object.keys(rest), ...Object.keys(before)])]
      .filter((key) => key !== 'root' && key !== 'concepts' && key !== 'extras')
      .filter((key) => before[key as keyof Budget] !== after[key as keyof Budget])
      .map((key) => [key, after[key as keyof Budget]])
  );
  const extras = diffExtras(before.extras, after.extras);
  const patch: BudgetPatch = { fields, concepts: [], tree: null, ...(extras.length > 0 ? { extras } : {}) };
  if (concepts !== before.concepts) {
    for (const key of new Set(changed ?? [...Object.keys(before.concepts), ...Object.keys(concepts)])) {
      const was = conceptOf(before, key);
      const now = conceptOf(after, key);
      if (was === now) continue;
      if (!now) patch.concepts.push([key, null]);
      else {
        const old = (was ?? {}) as Record<string, unknown>;
        const next = now as unknown as Record<string, unknown>;
        const change: Record<string, unknown> = {};
        for (const field of Object.keys(next)) if (next[field] !== old[field]) change[field] = next[field] ?? null;
        for (const field of Object.keys(old)) if (!Object.hasOwn(next, field)) change[field] = null;
        patch.concepts.push([key, change]);
      }
    }
  }
  if (root !== before.root) {
    const known = new Set<BudgetItem>();
    const learn = (item: BudgetItem) => {
      known.add(item);
      item.children.forEach(learn);
    };
    learn(before.root);
    const take = (item: BudgetItem): TreePatch => {
      if (known.has(item)) return { same: item.id };
      const { children, ...own } = item;
      return { item: own, children: children.map(take) };
    };
    patch.tree = take(root);
  }
  return patch;
}

/** Null when the patch is for another budget. */
export function applyPatch(before: Budget, patch: BudgetPatch): Budget | null {
  const after: Budget = { ...before, ...patch.fields };
  for (const key of Object.keys(patch.fields) as Array<keyof Budget>) if (after[key] === undefined) delete after[key];
  if (patch.extras) {
    const extras = withRows(before.extras, patch.extras);
    if (extras) after.extras = extras;
    else delete after.extras;
  }
  if (patch.concepts.length > 0) {
    const concepts = { ...before.concepts };
    for (const [key, change] of patch.concepts) {
      if (change === null) {
        delete concepts[key];
        continue;
      }
      const next = { ...conceptOf(before, key), ...change } as Record<string, unknown>;
      for (const field of Object.keys(change)) if (next[field] === null || next[field] === undefined) delete next[field];
      const concept = next as unknown as Concept;
      if (typeof concept.code !== 'string' || !Array.isArray(concept.breakdown) || !Array.isArray(concept.prices)) return null;
      put(concepts, key, concept);
    }
    after.concepts = concepts;
  }
  if (patch.tree) {
    const known = new Map<string, BudgetItem>();
    const learn = (item: BudgetItem) => {
      known.set(item.id, item);
      item.children.forEach(learn);
    };
    learn(before.root);
    let lost = false;
    const build = (tree: TreePatch): BudgetItem => {
      if ('same' in tree) {
        const item = known.get(tree.same);
        if (!item) lost = true;
        return item ?? before.root;
      }
      return { ...tree.item, children: tree.children.map(build) };
    };
    after.root = build(patch.tree);
    if (lost) return null;
  }
  return after;
}

/** A code may be `__proto__`, which an assignment would not store. */
export function put(concepts: Record<string, Concept>, key: string, concept: Concept): void {
  if (key === '__proto__') Object.defineProperty(concepts, key, { value: concept, enumerable: true, configurable: true, writable: true });
  else concepts[key] = concept;
}
