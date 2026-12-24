// K1 (docs/14): ignore hard clashes whose penetration is below a threshold.
import assert from 'node:assert/strict';
import {
  isBelowPenetrationThreshold,
  parseIgnoreBelowMm,
  splitByPenetrationThreshold
} from '../src/ui/viewer/clashThreshold.ts';
import { summarizeClashes } from '../src/ui/viewer/clashDetector.ts';

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS ${name}`);
  passed++;
}

const hard = (id, penetrationM) => ({ id, kind: 'hard', penetrationM, gapM: 0 });
const soft = (id, gapM) => ({ id, kind: 'soft', penetrationM: 0, gapM });

await test('parseIgnoreBelowMm reads mm, accepts a decimal comma, and treats bad input as no threshold', () => {
  assert.equal(parseIgnoreBelowMm('10'), 10);
  assert.equal(parseIgnoreBelowMm(' 2,5 '), 2.5);
  assert.equal(parseIgnoreBelowMm('0.5'), 0.5);
  for (const bad of ['', '0', '-3', 'abc', 'NaN', 'Infinity']) {
    assert.equal(parseIgnoreBelowMm(bad), 0, bad);
  }
});

await test('isBelowPenetrationThreshold: strictly below, hard clashes only, 0 disables it', () => {
  assert.equal(isBelowPenetrationThreshold(hard('a', 0.004), 5), true);
  // "menores de 5 mm": exactly 5 mm stays.
  assert.equal(isBelowPenetrationThreshold(hard('a', 0.005), 5), false);
  assert.equal(isBelowPenetrationThreshold(hard('a', 0.006), 5), false);
  // A soft clash has penetrationM = 0; the threshold never hides it.
  assert.equal(isBelowPenetrationThreshold(soft('s', 0.03), 5), false);
  // No threshold: even a zero-depth touching hard clash stays.
  assert.equal(isBelowPenetrationThreshold(hard('a', 0), 0), false);
});

await test('splitByPenetrationThreshold keeps order in both halves and counts only kept clashes', () => {
  // Same order buildClashDisplayEntries produces: hard by depth descending, then soft by gap.
  const entries = [hard('h40', 0.04), hard('h15', 0.015), hard('h3', 0.003), hard('h1', 0.001), soft('s30', 0.03)];
  const none = splitByPenetrationThreshold(entries, 0);
  assert.deepEqual(none.kept.map((e) => e.id), ['h40', 'h15', 'h3', 'h1', 's30']);
  assert.deepEqual(none.ignored, []);

  const ten = splitByPenetrationThreshold(entries, 10);
  assert.deepEqual(ten.kept.map((e) => e.id), ['h40', 'h15', 's30']);
  assert.deepEqual(ten.ignored.map((e) => e.id), ['h3', 'h1']);
  assert.deepEqual(summarizeClashes(ten.kept), { total: 3, hard: 2, soft: 1 });

  const all = splitByPenetrationThreshold(entries, 50);
  assert.deepEqual(all.kept.map((e) => e.id), ['s30']);
  assert.equal(all.ignored.length, 4);
  // The split is a partition: nothing lost, nothing duplicated.
  assert.equal(all.kept.length + all.ignored.length, entries.length);
});

console.log(`t172-clash-threshold-test: ${passed}/3 passed`);
