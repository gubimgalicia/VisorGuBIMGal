// Rare cases of the planner bug hunt (docs/19): float next to days off, levelling with mandatory tasks and cycles, copies of levelled tasks.
// Run: node --experimental-strip-types test/t220-rare-cases-test.mjs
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

const { addDaysIso, resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { applyLeveling, clearLeveling, levelSchedule } = await import('../src/domain/schedule4d/leveling.ts');
const { pasteSteps } = await import('../src/ui/components/gantt/ganttBulk.ts');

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

const week = { mode: 'workdays', workdays: [1, 2, 3, 4, 5] };
const crew = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }];
const uses = { assignments: [{ resource_id: 'R1', units: 1 }] };
const link = (pred_id, type = 'FS', lag_days = 0) => ({ pred_id, type, lag_days });
const step = (id, start, days, links = [], over = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: days, start_date: start, end_date: addDaysIso(start, days),
  depends_on: links.map((l) => l.pred_id), links, lag_days: 0, ifc_guids: [], ...over
});
const plan = (steps, over = {}) => ({ version: '1.0', project_name: 'x', start_date: '2026-01-05', calendar: week, resources: crew, steps, ...over });
const byId = (p, id) => p.steps.find((s) => s.id === id);

/** Latest start that moves neither the finish of the project nor, for the free float, any successor. */
function latestByTrying(p, id, free) {
  const base = resolveScheduleDates(p);
  const own = byId(base.schedule, id);
  const nexts = base.schedule.steps.filter((s) => s.links.some((l) => l.pred_id === id));
  let latest = own.start_date;
  for (let d = addDaysIso(latest, 1); d <= base.maxDate; d = addDaysIso(d, 1)) {
    if (own.duration_days > 0 && [0, 6].includes(new Date(d).getUTCDay())) continue;
    const moved = resolveScheduleDates({ ...p, steps: p.steps.map((s) => (s.id === id ? { ...s, leveling: { start_date: d } } : s)) });
    if (moved.maxDate > base.maxDate) break;
    if (free && nexts.some((s) => byId(moved.schedule, s.id).start_date !== s.start_date)) break;
    latest = d;
  }
  return latest;
}

test('C-14 the total float is what a task can really slip, with SF and SS links', () => {
  const p = plan([
    step('T3', '2026-03-09', 1),
    step('T4', '2026-03-09', 4, [link('T3', 'SF')]),
    step('T5', '2026-03-09', 2, [link('T4', 'SS', 3)]),
    step('T6', '2026-03-09', 6)
  ]);
  const cpm = resolveScheduleDates(p).cpmByStepId;
  for (const { id } of p.steps) assert.equal(cpm[id].lateStart, latestByTrying(p, id, false), id);
  assert.equal(cpm.T3.totalFloatDays, 5);
});

test('G-15 a task has no free float when a day more would move the milestone after it', () => {
  const p = plan([
    step('A', '2026-01-08', 3),
    step('M', '2026-01-11', 0, [link('A', 'FS', -1)], { constraint: { type: 'SNET', date: '2026-01-11' } }),
    step('L', '2026-01-08', 10)
  ], { calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] } });
  const { cpmByStepId } = resolveScheduleDates(p);
  assert.equal(cpmByStepId.A.freeFloatDays, 0);
  assert.equal(cpmByStepId.A.totalFloatDays, 7);
});

test('C-14 both floats agree with trying every date, in many small plans', () => {
  let seed = 7;
  const r = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  for (let k = 0; k < 400; k++) {
    const steps = Array.from({ length: 5 }, (_, i) => {
      const links = i > 0 && r(4) ? [link(`T${r(i)}`, ['FS', 'SS', 'FF', 'SF'][r(4)], r(2) ? 0 : r(7) - 3)] : [];
      return step(`T${i}`, addDaysIso('2026-01-05', r(12)), r(4) ? 1 + r(6) : 0, links);
    });
    const p = plan(steps);
    const { cpmByStepId } = resolveScheduleDates(p);
    for (const { id } of steps) {
      const c = cpmByStepId[id];
      assert.equal(c.lateStart, latestByTrying(p, id, false), `plan ${k}, total float of ${id}`);
      const free = resolveScheduleDates({ ...p, steps: [step('X', latestByTrying(p, id, true), 0)] }).minDate;
      let days = 0;
      for (let d = c.earlyStart; d < free; d = addDaysIso(d, 1)) if (![0, 6].includes(new Date(d).getUTCDay())) days++;
      assert.equal(c.freeFloatDays, Math.min(days, c.totalFloatDays), `plan ${k}, free float of ${id}`);
    }
  }
});

const pour = (over) => plan([
  step('Busy', '2026-03-02', 5, [], uses),
  step('Wall', '2026-03-02', 3, [], uses),
  step('Pour', '2026-03-05', 2, [link('Wall')], over)
]);

test('C-08 levelling says when it takes a task past a mandatory one that waits for it', () => {
  const proposal = levelSchedule(pour({ constraint: { type: 'MSO', date: '2026-03-05' } }), { withinFloat: false });
  assert.equal(proposal.moves.find((m) => m.stepId === 'Wall').to_date, '2026-03-09');
  assert.deepEqual(proposal.missedLimits, [
    { stepId: 'Wall', kind: 'link', successorId: 'Pour', limit_date: '2026-03-05', actual_date: '2026-03-12', lateDays: 5 }
  ]);
});

test('C-08 the warning also comes when the mandatory task is in a cycle', () => {
  const p = pour({ constraint: { type: 'MSO', date: '2026-03-05' } });
  byId(p, 'Pour').links.push(link('After'));
  p.steps.push(step('After', '2026-03-09', 1, [link('Pour')]));
  const { missedLimits } = levelSchedule(p, { withinFloat: false });
  assert.deepEqual(missedLimits.map((m) => [m.stepId, m.successorId]), [['Wall', 'Pour']]);
});

test('C-08 no warning for a mandatory task that still waits, nor for one that moves or has started', () => {
  for (const over of [{ constraint: { type: 'MSO', date: '2026-03-12' } }, {}, { actual_start: '2026-03-05' }]) {
    assert.deepEqual(levelSchedule(pour(over), { withinFloat: false }).missedLimits, []);
  }
});

const cycle = () => plan([
  step('F', '2026-01-05', 5, [], { ...uses, constraint: { type: 'MSO', date: '2026-01-05' } }),
  step('B', '2026-01-05', 5, [], uses),
  step('A', '2026-01-10', 1, [link('B')]),
  step('LONG', '2026-01-05', 30),
  step('C1', '2026-01-10', 5, [link('C2'), link('A')]),
  step('C2', '2026-01-15', 25, [link('C1')])
], { calendar: undefined });

test('G-13 levelling within the float never delays the project through tasks in a cycle', () => {
  const p = cycle();
  const proposal = levelSchedule(p, { withinFloat: true });
  assert.equal(proposal.finishAfter, proposal.finishBefore);
  assert.equal(resolveScheduleDates(applyLeveling(p, proposal)).maxDate, proposal.finishBefore);
  assert.deepEqual(proposal.moves, []);
  assert.equal(proposal.unresolved.length, 1);
});

test('G-13 with delays allowed, the tasks in a cycle that move are in the list', () => {
  const p = cycle();
  const proposal = levelSchedule(p, { withinFloat: false });
  const before = resolveScheduleDates(p).schedule;
  const after = resolveScheduleDates(applyLeveling(p, proposal)).schedule;
  const moved = after.steps.filter((s) => s.start_date !== byId(before, s.id).start_date).map((s) => s.id);
  assert.ok(moved.includes('C1') && moved.includes('C2'));
  assert.deepEqual(proposal.moves.map((m) => m.stepId).sort(), moved.sort());
  for (const m of proposal.moves) assert.equal(m.to_date, byId(after, m.stepId).start_date);
});

test('C-13 copies of levelled tasks keep their dates', () => {
  const p = plan([
    step('Busy', '2026-03-02', 8, [], { ...uses, constraint: { type: 'MSO', date: '2026-03-02' } }),
    step('Pred', '2026-03-02', 3),
    step('Task', '2026-03-05', 2, [link('Pred')], uses)
  ]);
  const levelled = resolveScheduleDates(applyLeveling(p, levelSchedule(p, { withinFloat: false }))).schedule;
  const start = byId(levelled, 'Task').start_date;
  assert.equal(start, '2026-03-12');
  const paste = (ids) => {
    const copied = levelled.steps.filter((s) => ids.includes(s.id));
    const { steps, added } = pasteSteps(levelled.steps, copied, new Set(), new Set(), undefined, { resources: crew });
    return { schedule: resolveScheduleDates({ ...levelled, steps }).schedule, id: added.at(-1) };
  };
  const both = paste(['Pred', 'Task']);
  assert.equal(byId(both.schedule, both.id).start_date, start);
  // Without the levelling, the copy follows its link, as the original does.
  const cleared = resolveScheduleDates(clearLeveling(both.schedule)).schedule;
  assert.equal(byId(cleared, both.id).start_date, byId(cleared, 'Task').start_date);
  // Alone nothing holds it back: the date is its own, and no levelling.
  const alone = paste(['Task']);
  assert.equal(byId(alone.schedule, alone.id).start_date, start);
  assert.equal(byId(alone.schedule, alone.id).leveling, undefined);
});

console.log(`t220-rare-cases-test: ${passed} passed`);
