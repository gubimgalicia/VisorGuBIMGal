// Large plans: a calendar is compiled once, a snapshot keeps what did not change, and the views share one calculation.
// Run: node --experimental-strip-types test/t219-large-plan-test.mjs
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

const { addWorkDuration, compileWorkCalendar, isWorkingDay } = await import('../src/domain/schedule4d/calendar.ts');
const { keepUnchanged } = await import('../src/domain/schedule4d/ganttBridge.ts');
const { resolveScheduleDates, resolveSharedPlan } = await import('../src/domain/schedule4d/schedule.ts');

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

const week = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };

test('a calendar is compiled once, and again when a list of it is replaced', () => {
  const calendar = { ...week };
  const first = compileWorkCalendar(calendar);
  assert.equal(compileWorkCalendar(calendar), first);
  assert.equal(addWorkDuration('2026-01-05', 2, calendar), '2026-01-08');
  calendar.holidays = [];
  assert.equal(addWorkDuration('2026-01-05', 2, calendar), '2026-01-07');
  calendar.workdays = [1];
  assert.equal(addWorkDuration('2026-01-05', 2, calendar), '2026-01-13');
  calendar.mode = 'calendar';
  assert.equal(addWorkDuration('2026-01-10', 2, calendar), '2026-01-12');
});

test('weekdays and holidays are right on both sides of 1970', () => {
  for (const [date, works] of [['1969-12-26', true], ['1969-12-27', false], ['1969-12-28', false], ['1969-12-29', true], ['1970-01-01', true], ['1970-01-03', false]]) {
    assert.equal(isWorkingDay(date, week), works, date);
  }
  assert.equal(isWorkingDay('1969-12-29', { ...week, holidays: ['1969-12-29'] }), false);
});

const plan = { version: '1.0', project_name: 'x', start_date: '2026-01-05', steps: [
  { id: 'A', name: 'A', phase: 'P', kind: 'construct', duration_days: 2, start_date: '2026-01-05', end_date: '2026-01-07', depends_on: [], links: [], lag_days: 0, ifc_guids: [] }] };

test('a snapshot with another date keeps the plan it had, and takes a plan that changed', () => {
  const before = { schedule: plan, activeDate: '2026-01-05', stepMatchCounts: { A: 1 }, selectedElement: null, canUndo: false };
  const moved = keepUnchanged(before, structuredClone({ ...before, activeDate: '2026-01-06' }));
  assert.equal(moved.schedule, plan);
  assert.equal(moved.stepMatchCounts, before.stepMatchCounts);
  assert.equal(moved.activeDate, '2026-01-06');

  const renamed = structuredClone(before);
  renamed.schedule.steps[0].name = 'B';
  renamed.measured = { status: 'measuring' };
  const next = keepUnchanged(moved, renamed);
  assert.equal(next.schedule.steps[0].name, 'B');
  assert.equal(next.activeDate, '2026-01-05');
  assert.deepEqual(next.measured, { status: 'measuring' });
  assert.equal(keepUnchanged(next, structuredClone(before)).measured, undefined);
  assert.equal(keepUnchanged(next, { ...structuredClone(before), schedule: null }).schedule, null);
  assert.equal(keepUnchanged(null, before), before);
});

test('two views of the same plan share its calculation', () => {
  const shared = resolveSharedPlan(plan);
  assert.equal(resolveSharedPlan(plan), shared);
  assert.deepEqual(shared, resolveScheduleDates(plan));
  assert.notEqual(resolveSharedPlan({ ...plan }), shared);
});

console.log(`t219-large-plan-test: ${passed} passed`);
