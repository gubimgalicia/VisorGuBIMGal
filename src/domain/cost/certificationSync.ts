import type { Certification } from './certification';

/** What became of one certification, for the other tabs that have the same budget. Null: it was removed. */
export interface CertificationChange {
  number: number;
  value: Certification | null;
  /** When. Of two changes of the same certification, everybody keeps the later one. */
  at: number;
}

/** When each certification last changed, those removed included. */
export type CertificationClock = Map<number, number>;

/** The changes from one list to the next, which the clock takes note of. */
export function changesBetween(
  before: readonly Certification[],
  after: readonly Certification[],
  clock: CertificationClock,
  now = Date.now()
): CertificationChange[] {
  const old = new Map(before.map((c) => [c.number, c]));
  const next = new Map(after.map((c) => [c.number, c]));
  return [...new Set([...old.keys(), ...next.keys()])]
    .filter((number) => old.get(number) !== next.get(number))
    .map((number) => {
      // Later than what is known, though the clock of the computer says otherwise. The fraction settles draws.
      const at = Math.max(now, Math.floor(clock.get(number) ?? 0) + 1) + Math.random() * 0.99;
      clock.set(number, at);
      return { number, value: next.get(number) ?? null, at };
    });
}

/** Everything that a tab knows, for one that has just opened the same budget. */
export const everyChange = (list: readonly Certification[], clock: CertificationClock): CertificationChange[] => {
  const values = new Map(list.map((c) => [c.number, c]));
  return [...new Set([...values.keys(), ...clock.keys()])].map((number) => ({
    number,
    value: values.get(number) ?? null,
    at: clock.get(number) ?? 0
  }));
};

/** The list with the changes that are later than what it has. The same list when there is none. */
export function withChanges(
  list: readonly Certification[],
  changes: readonly CertificationChange[],
  clock: CertificationClock
): readonly Certification[] {
  const values = new Map(list.map((c) => [c.number, c]));
  let changed = false;
  for (const { number, value, at } of changes) {
    if (at <= (clock.get(number) ?? (values.has(number) ? 0 : -1))) continue;
    clock.set(number, at);
    if (value) values.set(number, value);
    else if (!values.delete(number)) continue;
    changed = true;
  }
  return changed ? [...values.values()].sort((a, b) => a.number - b.number) : list;
}
