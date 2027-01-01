// Regression tests of the planner bug hunt (docs/19): levelled tasks, milestone limits and drags of started tasks.
// Run: node --experimental-strip-types test/t217-planner-bugs-test.mjs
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

const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { shiftSteps } = await import('../src/ui/components/gantt/ganttBulk.ts');
const { previewBarDrag, savedStepDates } = await import('../src/ui/components/gantt/ganttLayout.ts');
const { applyLeveling, clearLeveling, levelSchedule } = await import('../src/domain/schedule4d/leveling.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { limitAsDeadline } = await import('../src/domain/schedule4d/tracking.ts');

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

const calendar = { mode: 'workdays', workdays: [1, 2, 3, 4, 5] };
const after = (pred_id) => ({ links: [{ pred_id, type: 'FS', lag_days: 0 }], depends_on: [pred_id] });
const crew = { assignments: [{ resource_id: 'R', units: 1 }] };
const step = (id, start_date, duration_days, over = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days, start_date, end_date: start_date,
  depends_on: [], lag_days: 0, ifc_guids: [], ...over
});
const plan = (steps, over = {}) =>
  resolveScheduleDates({ version: '1.0', project_name: 'x', start_date: '2026-01-05', calendar, steps, ...over }).schedule;
const stepOf = (schedule, id) => schedule.steps.find((s) => s.id === id);

/** `Task` is levelled to 2026-03-16 behind `Busy`. */
const levelledStore = (task) => {
  const base = plan([step('Busy', '2026-03-02', 10, crew), step('Pred', '2026-03-02', 3), step('Task', '2026-03-05', 5, { ...crew, ...task })], {
    resources: [{ id: 'R', name: 'Crew', kind: 'crew', units: 1 }]
  });
  const store = createSchedule4dStore();
  store.setSchedule(applyLeveling(base, levelSchedule(base, { withinFloat: false })));
  const task_ = () => stepOf(store.getState().schedule, 'Task');
  assert.equal(task_().start_date, '2026-03-16');
  assert.ok(task_().leveling);
  return { store, task: task_ };
};

test('C-01 a levelled task stays where its predecessor took it when the link goes', () => {
  const ways = {
    link: (store) => store.removeStepLink('Task', 'Pred'),
    task: (store) => store.removeStep('Pred'),
    form: (store, task) => store.upsertStep({ ...task(), links: [], depends_on: [], lag_days: 0 })
  };
  for (const [way, remove] of Object.entries(ways)) {
    const { store, task } = levelledStore(after('Pred'));
    store.upsertStep({ ...stepOf(store.getState().schedule, 'Pred'), start_date: '2026-05-04' });
    assert.equal(task().start_date, '2026-05-07', way);
    remove(store, task);
    assert.equal(task().start_date, '2026-05-07', way);
    assert.equal(task().leveling, undefined, way);
    store.undo();
    assert.deepEqual([task().start_date, Boolean(task().leveling)], ['2026-05-07', true], way);
  }
});

test('C-01 the same when a constraint held the levelled task', () => {
  const { store, task } = levelledStore({});
  store.upsertStep({ ...task(), constraint: { type: 'SNET', date: '2026-05-07' } });
  assert.equal(task().start_date, '2026-05-07');
  store.upsertStep({ ...task(), constraint: undefined });
  assert.equal(task().start_date, '2026-05-07');
});

test('C-01 a delay that still holds the task stays, and can be removed', () => {
  // The holiday moves the task past the date of its levelling, but it is the levelling that holds it.
  for (const holidays of [[], ['2026-03-16']]) {
    const { store, task } = levelledStore(after('Pred'));
    store.setCalendar({ ...calendar, holidays });
    store.removeStepLink('Task', 'Pred');
    assert.equal(task().start_date, holidays.length ? '2026-03-17' : '2026-03-16');
    assert.ok(task().leveling);
    store.setSchedule(clearLeveling(store.getState().schedule));
    assert.equal(task().start_date, '2026-03-05');
  }
});

test('G-17 moving levelled tasks ends their delay, also when a link already takes them there', () => {
  const base = plan([
    step('T1', '2026-01-12', 5, { leveling: { start_date: '2026-01-12', original_date: '2026-01-05' } }),
    step('T2', '2026-01-19', 5, { ...after('T1'), leveling: { start_date: '2026-01-19', original_date: '2026-01-12' } })
  ]);
  const moved = shiftSteps(base, new Set(['T1', 'T2']), 2).steps;
  assert.deepEqual(moved.map((s) => [s.start_date, s.leveling, s.constraint]), [
    ['2026-01-14', undefined, undefined],
    ['2026-01-21', undefined, undefined]
  ]);
  // A task that was not chosen keeps its delay.
  assert.ok(stepOf({ steps: shiftSteps(base, new Set(['T1']), 2).steps }, 'T2').leveling);
});

test('G-14 a milestone on a day off meets its own "start no later than" date', () => {
  const resolved = resolveScheduleDates(plan([step('M', '2026-01-10', 0, { constraint: { type: 'SNLT', date: '2026-01-10' } })]));
  const cpm = resolved.cpmByStepId.M;
  assert.deepEqual([cpm.lateStart, cpm.totalFloatDays], ['2026-01-10', 0]);
});

test('G-04 the deadline that replaces a start limit allows the same dates, neither more nor fewer', () => {
  for (const date of ['2026-01-15', '2026-01-16', '2026-01-17', '2026-01-18', '2026-01-19']) {
    for (const duration_days of [0, 1, 3]) {
      const constraint = { type: 'SNLT', date };
      // A long task leaves the limit as the only thing that sets the late date.
      const both = [{ constraint }, limitAsDeadline(step('S', '2026-01-05', duration_days, { constraint }), duration_days, calendar)];
      const [before, now] = both.map((limit) => {
        const r = resolveScheduleDates(plan([step('S', '2026-01-05', duration_days, limit), step('Long', '2026-01-05', 40)]));
        return r.cpmByStepId.S.lateStart;
      });
      assert.equal(now, before, `${date}, ${duration_days} d`);
      if (duration_days === 0) assert.equal(before, date);
    }
  }
});

test('G-10 the finish of a task under way ends where it was dragged', () => {
  for (const percent_complete of [0, 10, 25, 50, 75, 90]) {
    for (const [deltaDays, workdays] of [[3, 1], [4, 2], [7, 5], [10, 6]]) {
      const schedule = plan([step('T', '2026-01-05', 10, { actual_start: '2026-01-05', percent_complete })], { status_date: '2026-01-09' });
      const task = schedule.steps[0];
      const dragged = previewBarDrag(task, 'resize-end', deltaDays, calendar);
      const left = (s) => resolveScheduleDates({ ...schedule, steps: [s] }).schedule.steps[0];
      const wanted = left({ ...task, remaining_days: 10 - Math.round(percent_complete / 10) + (dragged.duration_days - 10) }).end_date;
      assert.ok(dragged.duration_days > 10);
      assert.equal(savedStepDates(schedule, dragged).end_date, wanted, `${percent_complete} %, ${workdays} d`);
      assert.ok(wanted > task.end_date);
    }
  }
});

test('G-10 the days left never go below one, and the percentage stays', () => {
  const schedule = plan([step('T', '2026-01-05', 10, { actual_start: '2026-01-05', percent_complete: 50 })], { status_date: '2026-01-09' });
  const dragged = previewBarDrag(schedule.steps[0], 'resize-end', -10, calendar);
  assert.equal(dragged.percent_complete, 50);
  assert.ok((dragged.remaining_days ?? 1) >= 1);
  assert.equal(savedStepDates(schedule, dragged).end_date, '2026-01-13');
});

console.log(`t217-planner-bugs-test: ${passed} passed`);
