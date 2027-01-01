// Where the planner opens and how tall it is. Run: node --experimental-strip-types test/t223-gantt-place-test.mjs
import assert from 'node:assert/strict';
import { clampDockHeight, cleanPlace, loadPlace, savePlace, tooSmallToDock } from '../src/ui/components/gantt/ganttPlace.ts';

const first = { where: 'docked', height: null, maximised: false, budget: 'docked' };
for (const raw of [null, undefined, 7, 'window', [], { where: 'moon', height: 'tall', maximised: 1 }, { height: 20 }, { height: NaN }]) {
  assert.deepEqual(cleanPlace(raw), first);
}
assert.deepEqual(cleanPlace({ where: 'window', height: 400.4, maximised: true }), { where: 'window', height: 400, maximised: true, budget: 'docked' });
assert.equal(cleanPlace({ budget: 'window' }).budget, 'window');
assert.equal(cleanPlace({ budget: 7 }).budget, 'docked');

assert.equal(clampDockHeight(300, 700), 300);
assert.equal(clampDockHeight(900, 700), 460, 'the viewer keeps its part');
assert.equal(clampDockHeight(50, 700), 245);
assert.equal(clampDockHeight(300, 400), 245, 'a short window: the planner stays usable');

assert.ok(tooSmallToDock(800, 600) && tooSmallToDock(1366, 500), 'no room for the table of the budget');
assert.ok(!tooSmallToDock(1366, 650) && !tooSmallToDock(1024, 700), 'a laptop keeps the model in sight');

// Blocked storage (no localStorage here) is not an error.
delete globalThis.localStorage;
assert.deepEqual(loadPlace(), first);
savePlace(first);
const saved = new Map();
globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
savePlace({ where: 'window', height: 350, maximised: false, budget: 'docked' });
assert.deepEqual(loadPlace(), { where: 'window', height: 350, maximised: false, budget: 'docked' });
console.log('t223-gantt-place-test: passed');
