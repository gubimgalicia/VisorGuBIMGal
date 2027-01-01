// Bulk edits, copy and paste of Gantt tasks (`ganttBulk.ts`).
// Run: node --experimental-strip-types test/t200-gantt-bulk-test.mjs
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


const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { addScheduleDays: shiftDays } = await import('../src/domain/schedule4d/calendar.ts');
const { linkedStart, rescheduleStep } = await import('../src/ui/components/gantt/ganttLayout.ts');
const B = await import('../src/ui/components/gantt/ganttBulk.ts');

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

const fs = (pred_id, lag_days = 0) => ({ pred_id, type: 'FS', lag_days });
const step = (id, start, days, links = [], extra = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: days, start_date: start, end_date: start,
  depends_on: links.map((l) => l.pred_id), lag_days: 0, links, ifc_guids: [], ...extra
});
const plan = (steps, extra = {}) =>
  resolveScheduleDates({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps, ...extra }).schedule;
const pick = (...ids) => new Set(ids);
const brief = (steps) => steps.map((s) => [s.id, s.start_date, s.constraint ? `${s.constraint.type} ${s.constraint.date}` : '']);

test('moving a chain pins only what its links do not already move', () => {
  const p = plan([step('A', '2026-01-05', 5), step('B', '2026-01-05', 5, [fs('A')]), step('C', '2026-01-05', 5, [fs('B')])]);
  // Listed backwards: the order of the list must not matter.
  const moved = B.shiftSteps({ ...p, steps: [...p.steps].reverse() }, pick('A', 'B'), 3);
  assert.deepEqual(brief(moved.steps).reverse(), [['A', '2026-01-08', ''], ['B', '2026-01-13', ''], ['C', '2026-01-18', '']]);
  assert.deepEqual([moved.done, moved.changed], [2, true]);
  const tail = B.shiftSteps(p, pick('B', 'C'), 3);
  assert.deepEqual(brief(tail.steps), [['A', '2026-01-05', ''], ['B', '2026-01-13', 'SNET 2026-01-13'], ['C', '2026-01-18', '']]);
  const back = B.shiftSteps({ ...p, steps: tail.steps }, pick('B', 'C'), -3);
  assert.deepEqual(brief(back.steps), brief(p.steps), 'moving back removes the pin');
});

test('links and started tasks hold their place, and are not counted as moved', () => {
  const p = plan([
    step('A', '2026-01-05', 5),
    step('B', '2026-01-05', 5, [fs('A')]),
    step('S', '2026-01-05', 5, [], { actual_start: '2026-01-05', percent_complete: 20 }),
    step('M', '2026-02-01', 2, [fs('A')], { constraint: { type: 'MSO', date: '2026-02-01' } })
  ]);
  const early = B.shiftSteps(p, pick('B', 'S'), -2);
  assert.deepEqual([early.done, early.changed], [0, false]);
  assert.deepEqual(brief(early.steps), brief(p.steps));
  const fixed = B.shiftSteps(p, pick('M'), 4);
  assert.deepEqual(brief(fixed.steps)[3], ['M', '2026-02-05', 'MSO 2026-02-05']);
});

test('one pass gives the same plan as solving everything after each level of links', () => {
  /** Slow and plain: whole-plan solutions, one level of links at a time. */
  const reference = (p, ids, days) => {
    let cur = p;
    const targets = new Map(p.steps.filter((s) => ids.has(s.id) && !s.actual_start).map((s) => [s.id, shiftDays(s.start_date, days, p.calendar)]));
    for (const { id } of p.steps) { // these plans list predecessors first
      if (!targets.has(id)) continue;
      const linkStart = linkedStart(cur, id);
      const steps = cur.steps.map((s) => (s.id === id ? rescheduleStep(s, targets.get(id), s.duration_days, p.calendar, linkStart) : s));
      cur = resolveScheduleDates({ ...cur, steps }).schedule;
    }
    return cur.steps;
  };
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const types = ['SNET', 'SNLT', 'FNET', 'FNLT', 'MSO', 'MFO'];
  const day = (n) => shiftDays('2026-01-05', n);
  for (let round = 0; round < 400; round++) {
    const steps = Array.from({ length: 9 }, (_, i) => {
      const links = Array.from({ length: i }, (_, j) => `S${j}`)
        .filter(() => rnd(4) === 0)
        .map((pred_id) => ({ pred_id, type: ['FS', 'FS', 'SS', 'FF', 'SF'][rnd(5)], lag_days: rnd(5) - 1 }));
      const extra = {};
      if (rnd(3) === 0) extra.constraint = { type: types[rnd(6)], date: day(rnd(30)) };
      if (rnd(6) === 0) Object.assign(extra, { actual_start: day(rnd(8)), percent_complete: 30 });
      return step(`S${i}`, day(rnd(15)), rnd(6), links, extra);
    });
    const p = plan(steps, {
      ...(rnd(2) ? { calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: [day(9)] } } : {}),
      ...(rnd(2) ? { status_date: day(rnd(12)) } : {})
    });
    const ids = new Set(p.steps.filter(() => rnd(2)).map((s) => s.id));
    const days = rnd(15) - 7;
    if (days === 0) continue;
    assert.deepEqual(brief(B.shiftSteps(p, ids, days).steps), brief(reference(p, ids, days)), `plan ${round}`);
  }
});

test('moves count working days, and a cycle does not hang', () => {
  const calendar = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-12'] };
  const p = plan([step('A', '2026-01-08', 2), step('B', '2026-01-08', 1, [fs('A')])], { calendar });
  const next = B.shiftSteps(p, pick('A', 'B'), 2);
  assert.deepEqual(brief(next.steps), [['A', '2026-01-13', ''], ['B', '2026-01-15', '']]);
  assert.deepEqual(brief(B.shiftSteps({ ...p, steps: next.steps }, pick('A', 'B'), -2).steps), brief(p.steps));
  const preview = B.previewShift(p.steps, pick('A'), 2, { calendar });
  assert.deepEqual([...preview.values()].map((s) => [s.start_date, s.end_date]), [['2026-01-13', '2026-01-15']]);
  assert.equal(B.previewShift(p.steps, pick('A'), 0, { calendar }).size, 0);

  const loop = plan([step('X', '2026-01-05', 1, [fs('Y')]), step('Y', '2026-01-05', 1, [fs('X')])]);
  assert.equal(B.shiftSteps(loop, pick('X', 'Y'), 1).steps.length, 2);
});

test('a chain of 300 tasks among 2000 moves in reasonable time', () => {
  const steps = Array.from({ length: 2000 }, (_, i) => step(`T${i}`, '2026-01-05', 1, i > 0 && i < 300 ? [fs(`T${i - 1}`)] : []));
  const p = plan(steps);
  const began = performance.now();
  const moved = B.shiftSteps(p, new Set(steps.map((s) => s.id)), 5);
  const ms = performance.now() - began;
  console.log(`     ${Math.round(ms)} ms`);
  assert.equal(moved.done, 2000);
  assert.ok(moved.steps.every((s) => !s.constraint));
  assert.ok(ms < 5000);
});

test('one value for several tasks', () => {
  const p = plan(
    [
      step('A', '2026-01-05', 5),
      step('B', '2026-01-05', 5),
      step('F', '2026-01-05', 5, [], { actual_start: '2026-01-05', actual_finish: '2026-01-09', percent_complete: 100 })
    ],
    { status_date: '2026-01-07' }
  );
  const values = (r, key) => r.steps.map((s) => s[key]);
  const longer = B.changeSteps(p, pick('A', 'F'), { field: 'duration', value: 8 });
  assert.deepEqual([values(longer, 'duration_days'), longer.done], [[8, 5, 5], 1], 'finished work keeps its duration');
  const done = B.changeSteps(p, pick('A', 'B'), { field: 'percent', value: 100 });
  assert.deepEqual(values(done, 'actual_finish'), ['2026-01-07', '2026-01-07', '2026-01-09']);
  assert.deepEqual(values(B.changeSteps(p, pick('B'), { field: 'phase', value: ' T / F1 ' }), 'phase'), ['P', 'T / F1', 'P']);
  assert.deepEqual(values(B.changeSteps(p, pick('B'), { field: 'kind', value: 'temporary' }), 'kind'), ['construct', 'temporary', 'construct']);
  const same = B.changeSteps(p, pick('A'), { field: 'phase', value: 'P' });
  assert.deepEqual([same.changed, same.done], [false, 1]);
});

test('deleting removes the links to the deleted tasks, in both formats', () => {
  const p = plan([step('A', '2026-01-05', 5), step('B', '2026-01-05', 5), step('C', '2026-01-05', 5, [fs('A', 2), fs('B')])]);
  const [b, c] = B.removeSteps(p.steps, pick('A'));
  assert.deepEqual([b.id, c.links, c.depends_on, c.lag_days], ['B', [fs('B')], ['B'], 0]);
});

test('copies keep their inner links and drop everything that belongs to the original', () => {
  const p = plan([
    step('A', '2026-01-05', 5),
    step('B', '2026-01-05', 5, [fs('A')], {
      ifc_guids: ['g'], ifc_classes: ['IfcSlab'], storey: 'F1', selection_set_id: 's', pset_filter: { property: 'p', value: 'v' },
      actual_start: '2026-01-10', percent_complete: 50, install: { method: 'auto', equipment_id: 'gone' }, notes: 'n'
    }),
    step('T4', '2026-01-05', 5, [fs('B', 1), fs('A')])
  ]);
  const clip = B.tasksToClipboard(p.steps, pick('B', 'T4'));
  assert.equal(clip.text.split('\n').length, 2);
  assert.equal(clip.text.split('\n')[1].split('\t')[0], 'T4');
  const copied = B.tasksFromClipboard(clip.tasks);
  const { steps, added } = B.pasteSteps(p.steps, copied, pick('B'), new Set());
  assert.deepEqual(added, ['T5', 'T6'], 'T4 is taken');
  assert.deepEqual(steps.map((s) => s.id), ['A', 'B', 'T5', 'T6', 'T4']);
  const [b2, c2] = [steps[2], steps[3]];
  assert.deepEqual(c2.links, [fs('T5', 1)]);
  assert.deepEqual([b2.links, b2.depends_on, b2.start_date, b2.notes], [[], [], '2026-01-10', 'n']);
  for (const key of ['ifc_classes', 'storey', 'selection_set_id', 'pset_filter', 'actual_start', 'percent_complete']) {
    assert.equal(b2[key], undefined, key);
  }
  assert.deepEqual([b2.ifc_guids, b2.install.equipment_id], [[], undefined]);
  assert.deepEqual(p.steps[1].ifc_guids, ['g'], 'the original is untouched');
  assert.deepEqual(B.pasteSteps([], copied, new Set(), new Set()).added, ['T1', 'T2']);
  assert.deepEqual(B.pasteSteps(p.steps, copied, new Set(), new Set()).steps.at(-1).id, 'T6', 'at the end');
});

test('foreign or broken clipboard content adds nothing', () => {
  for (const raw of ['', 'null', '{', '[]', '{"version":2,"steps":[]}', '{"version":1,"steps":[{"id":1}]}']) {
    assert.deepEqual(B.tasksFromClipboard(raw), [], raw);
  }
});

console.log(`t200-gantt-bulk-test: ${passed} passed`);
