// Moving tasks and groups in the outline (`wbsMove.ts`) and where a dragged row lands.
// Run: node --experimental-strip-types test/t201-wbs-move-test.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
          if (existsSync(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
      throw err;
    }
  }
});


const { moveInWbs, placeInWbs } = await import('../src/domain/schedule4d/wbsMove.ts');
const { flattenRows, rowDropAt } = await import('../src/ui/components/gantt/ganttLayout.ts');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const plan = (...rows) => rows.map(([id, phase]) => ({
  id, name: id, phase, kind: 'construct', duration_days: 1, start_date: '2026-01-05', end_date: '2026-01-06',
  depends_on: [], lag_days: 0, ifc_guids: []
}));
const pick = (...ids) => ({ kind: 'steps', ids: new Set(ids) });
const group = (path) => ({ kind: 'group', path });
const text = (r) => r && r.steps.map((s) => `${s.id}:${s.phase}`).join(' ');
const base = plan(['a', 'T / F1'], ['b', 'T / F1'], ['c', 'T / F2'], ['d', 'U'], ['e', 'U']);

test('tasks move up and down inside their group, as a block, and stop at its edge', () => {
  assert.equal(text(moveInWbs(base, pick('b'), 'up')), 'b:T / F1 a:T / F1 c:T / F2 d:U e:U');
  assert.equal(moveInWbs(base, pick('a'), 'up'), null);
  assert.equal(moveInWbs(base, pick('d', 'e'), 'down'), null);
  const four = plan(['a', 'P'], ['b', 'P'], ['c', 'P'], ['d', 'P']);
  assert.equal(text(moveInWbs(four, pick('b', 'c'), 'up')), 'b:P c:P a:P d:P');
  assert.equal(text(moveInWbs(four, pick('a', 'c'), 'down')), 'b:P a:P d:P c:P');
  assert.equal(text(moveInWbs(four, pick('a', 'c'), 'up')), 'a:P c:P b:P d:P');
});

test('groups move with everything inside', () => {
  assert.equal(text(moveInWbs(base, group('T'), 'down')), 'd:U e:U a:T / F1 b:T / F1 c:T / F2');
  const up = moveInWbs(base, group('T / F2'), 'up');
  assert.equal(text(up), 'c:T / F2 a:T / F1 b:T / F1 d:U e:U');
  assert.equal(up.path, 'T / F2');
  assert.equal(moveInWbs(base, group('gone'), 'up'), null);
});

test('indent and outdent', () => {
  const inside = moveInWbs(base, group('U'), 'indent');
  assert.equal(text(inside), 'a:T / F1 b:T / F1 c:T / F2 d:T / U e:T / U');
  assert.equal(inside.path, 'T / U');
  assert.equal(text(moveInWbs(inside.steps, group('T / U'), 'outdent')), text({ steps: base }), 'and back');
  assert.equal(text(moveInWbs(base, pick('a', 'b'), 'outdent')), 'a:T b:T c:T / F2 d:U e:U');
  assert.equal(moveInWbs(base, pick('d'), 'outdent'), null, 'a task needs a group');
  assert.equal(moveInWbs(base, group('T'), 'indent'), null, 'nothing above');
  const mixed = plan(['a', 'T / F1'], ['x', 'T']);
  assert.equal(text(moveInWbs(mixed, pick('x'), 'indent')), 'a:T / F1 x:T / F1');
});

test('a group never merges into another with its name', () => {
  const twins = plan(['a', 'A / F1'], ['b', 'B / F1']);
  const r = placeInWbs(twins, group('B / F1'), { at: 'end', path: 'A' });
  assert.equal(text(r), 'a:A / F1 b:A / F1 (2)');
  assert.equal(r.path, 'A / F1 (2)');
  assert.equal(moveInWbs(plan(['a', 'X / X']), group('X / X'), 'outdent').path, 'X', 'an emptied group is gone');
});

test('placing tasks', () => {
  assert.equal(text(placeInWbs(base, pick('e'), { at: 'before', stepId: 'b' })), 'a:T / F1 e:T / F1 b:T / F1 c:T / F2 d:U');
  assert.equal(text(placeInWbs(base, pick('e', 'a'), { at: 'after', stepId: 'c' })), 'b:T / F1 c:T / F2 a:T / F2 e:T / F2 d:U');
  assert.equal(placeInWbs(base, pick('a', 'b'), { at: 'after', stepId: 'a' }), null, 'already there');
  assert.equal(text(placeInWbs(base, pick('a'), { at: 'before', path: 'U' })), 'b:T / F1 c:T / F2 a:T d:U e:U', 'end of the group above');
  assert.equal(text(placeInWbs(base, pick('d'), { at: 'end', path: null })), 'a:T / F1 b:T / F1 c:T / F2 e:U d:U');
  assert.equal(placeInWbs(base, pick('d'), { at: 'after', stepId: 'gone' }), null);
});

test('placing groups', () => {
  assert.equal(text(placeInWbs(base, group('U'), { at: 'before', path: 'T' })), 'd:U e:U a:T / F1 b:T / F1 c:T / F2');
  assert.equal(text(placeInWbs(base, group('T'), { at: 'end', path: null })), 'd:U e:U a:T / F1 b:T / F1 c:T / F2');
  assert.equal(placeInWbs(base, group('T'), { at: 'end', path: 'T / F1' }), null, 'inside itself');
  assert.equal(placeInWbs(base, group('T'), { at: 'start', path: 'T' }), null);
  const loose = plan(['a', ''], ['b', 'U']);
  assert.equal(placeInWbs(loose, group('U'), { at: 'end', path: '' }), null, 'no subgroups without a name');
  assert.equal(text(placeInWbs(loose, pick('b'), { at: 'end', path: '' })), 'a: b:');
  assert.equal(text(placeInWbs(loose, group('U'), { at: 'before', path: '' })), 'b:U a:');
});

test('nothing is lost or duplicated, and links are untouched, over random moves', () => {
  let seed = 11;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let steps = plan(...Array.from({ length: 14 }, (_, i) => [`s${i}`, ['A', 'A / B', 'A / B / C', 'D', 'D / B', ''][i % 6]]));
  steps = steps.map((s, i) => (i ? { ...s, links: [{ pred_id: `s${i - 1}`, type: 'FS', lag_days: 1 }] } : s));
  const links = (list) => Object.fromEntries(list.map((s) => [s.id, s.links]));
  const start = links(steps);
  let applied = 0;
  for (let i = 0; i < 3000; i++) {
    const rows = flattenRows(steps, new Set());
    const row = rows[rnd(rows.length)];
    const source = row.kind === 'phase' ? group(row.phase) : pick(row.step.id, `s${rnd(14)}`);
    const drop = rowDropAt(rows, rnd((rows.length + 1) * 10) / 10);
    const r = rnd(2) ? placeInWbs(steps, source, drop.place) : moveInWbs(steps, source, ['up', 'down', 'indent', 'outdent'][rnd(4)]);
    if (!r) continue;
    applied++;
    assert.deepEqual(links(r.steps), start);
    assert.equal(r.steps.length, 14);
    if (r.path !== undefined) assert.ok(flattenRows(r.steps, new Set()).some((x) => x.kind === 'phase' && x.phase === r.path), r.path);
    // The list is already in the order that the rows show.
    assert.deepEqual(flattenRows(r.steps, new Set()).flatMap((x) => (x.kind === 'task' ? [x.step.id] : [])), r.steps.map((s) => s.id));
    steps = r.steps;
  }
  assert.ok(applied > 1000, String(applied));
});

test('where a dragged row lands', () => {
  const rows = flattenRows(base, new Set(['U'])); // T, F1, a, b, F2, c, U (closed)
  assert.deepEqual(rowDropAt(rows, 2.2), { place: { at: 'before', stepId: 'a' }, line: 2, level: 3 });
  assert.deepEqual(rowDropAt(rows, 2.7), { place: { at: 'after', stepId: 'a' }, line: 3, level: 3 });
  assert.deepEqual(rowDropAt(rows, 0.1).place, { at: 'before', path: 'T' });
  assert.deepEqual(rowDropAt(rows, 1.9).place, { at: 'start', path: 'T / F1' });
  assert.deepEqual(rowDropAt(rows, 6.9).place, { at: 'end', path: 'U' }, 'closed: at the end');
  assert.deepEqual(rowDropAt(rows, 40).place, { at: 'end', path: null });
  assert.equal(rowDropAt([], 1), null);
});

console.log(`t201-wbs-move-test: ${passed} passed`);
