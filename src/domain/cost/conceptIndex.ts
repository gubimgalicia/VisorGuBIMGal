import { conceptOf, type Budget, type Concept } from './types';

/**
 * What takes too long to look for among 60,000 concepts at each change. It is made once, and goes from each
 * budget to the ones that come from it.
 */
interface ConceptIndex {
  /** Who names each code in its breakdown, and which keys have each code. Now or in some budget of before: to be checked. */
  users: Map<string, Set<string>>;
  keys: Map<string, Set<string>>;
  /** How many times each code is used in any way. Exact. */
  names: Map<string, number>;
}

type Concepts = Pick<Budget, 'concepts'>;
const known = new WeakMap<object, ConceptIndex>();

const add = (map: Map<string, Set<string>>, code: string, key: string): void => {
  const set = map.get(code);
  if (set) set.add(key);
  else map.set(code, new Set([key]));
};
function learn({ users, keys }: ConceptIndex, key: string, concept: Concept): void {
  add(keys, concept.code, key);
  for (const line of concept.breakdown) add(users, line.code, key);
}
function count(names: Map<string, number>, key: string, { code, aliases, breakdown }: Concept, by: 1 | -1): void {
  const one = (name: string) => names.set(name, (names.get(name) ?? 0) + by);
  one(key);
  one(code);
  aliases?.forEach(one);
  for (const line of breakdown) one(line.code);
}

function indexOf({ concepts }: Concepts): ConceptIndex {
  let index = known.get(concepts);
  if (index) return index;
  index = { users: new Map(), keys: new Map(), names: new Map() };
  for (const [key, concept] of Object.entries(concepts)) {
    learn(index, key, concept);
    count(index.names, key, concept, 1);
  }
  known.set(concepts, index);
  return index;
}

/** `after` comes from `before`, and only these concepts may be different. */
export function carryIndex(before: Concepts, after: Concepts, changed: Iterable<string>): void {
  if (known.has(after.concepts)) return;
  const index = indexOf(before);
  const names = new Map(index.names);
  for (const key of new Set(changed)) {
    const was = conceptOf(before, key);
    const now = conceptOf(after, key);
    if (was) count(names, key, was, -1);
    if (now) {
      count(names, key, now, 1);
      learn(index, key, now);
    }
  }
  known.set(after.concepts, { users: index.users, keys: index.keys, names });
}

/** Whether the code means something here: also a synonym, or one that a breakdown names and nobody describes. */
export const isNamed = (budget: Concepts, code: string): boolean => (indexOf(budget).names.get(code) ?? 0) > 0;

export const keysWithCode = (budget: Concepts, code: string): string[] =>
  [...(indexOf(budget).keys.get(code) ?? [])].filter((key) => conceptOf(budget, key)?.code === code);

/** The concepts that have it in their breakdown. */
export const directUsers = (budget: Concepts, key: string): string[] =>
  [...(indexOf(budget).users.get(key) ?? [])].filter((user) => conceptOf(budget, user)?.breakdown.some((l) => l.code === key));

/** Those concepts and the ones that are made of some of them, at any depth. */
export function usersOf(budget: Concepts, keys: Iterable<string>): Set<string> {
  const found = new Set(keys);
  // A set also goes through what is added meanwhile.
  for (const key of found) for (const user of directUsers(budget, key)) found.add(user);
  return found;
}
