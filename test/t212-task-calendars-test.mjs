// C11: task calendars outside the engine: causes, comparison, tracking, drag, bulk edit, paste, print.
// Run: node --experimental-strip-types test/t212-task-calendars-test.mjs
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

const C = await import('../src/domain/schedule4d/calendar.ts');
const S = await import('../src/domain/schedule4d/schedule.ts');
const D = await import('../src/domain/schedule4d/scheduleDrivers.ts');
const X = await import('../src/domain/schedule4d/scheduleCompare.ts');
const K = await import('../src/domain/schedule4d/tracking.ts');
const P = await import('../src/domain/schedule4d/ganttPrint.ts');
const L = await import('../src/ui/components/gantt/ganttLayout.ts');
const B = await import('../src/ui/components/gantt/ganttBulk.ts');
const V = await import('../src/ui/components/gantt/ganttView.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');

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

const link = (pred_id, type = 'FS', lag_days = 0) => ({ pred_id, type, lag_days });
const step = (id, days, over = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: days, start_date: '2026-01-05', end_date: '2026-01-06',
  depends_on: [], lag_days: 0, links: [], ifc_guids: [], ...over
});
const week = { mode: 'workdays', workdays: [1, 2, 3, 4, 5] };
const calendars = [
  { id: 'SAT', name: 'Hormigonado', mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] },
  { id: 'WE', name: 'Cortes de vía', mode: 'workdays', workdays: [0, 6] },
  { id: 'ALL', name: 'Todos los días', mode: 'calendar' }
];
const plan = (steps, extra = {}) =>
  S.resolveScheduleDates({
    version: '1.0', project_name: 'x', start_date: '2026-01-05', calendar: week, calendars, steps, ...extra
  }).schedule;
const bulk = (result) => plan(result.steps);
const get = (p, id) => p.steps.find((s) => s.id === id);
const span = (s) => `${s.start_date} ${s.end_date}`;

let seed = 12;
const r = (n) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor(seed / 65536) % n;
};
const day = () => S.addDaysIso('2026-01-01', r(60));
function randomPlan(n, { leveling = true } = {}) {
  const steps = [];
  for (let i = 0; i < n; i++) {
    const links = [];
    for (let k = i > 0 ? r(3) : 0; k > 0; k--) links.push(link(`s${r(i)}`, ['FS', 'SS', 'FF', 'SF'][r(4)], r(9) - 4));
    const s = step(`s${i}`, r(6) === 0 ? 0 : 1 + r(9), { start_date: day(), links, calendar_id: [undefined, 'SAT', 'WE', 'ALL'][r(4)] });
    if (r(5) === 0) s.constraint = { type: ['SNET', 'FNET', 'MSO', 'MFO'][r(4)], date: day() };
    else if (leveling && r(4) === 0) s.leveling = { start_date: S.addDaysIso(s.start_date, 5 + r(20)), original_date: s.start_date };
    steps.push(s);
  }
  return plan(steps);
}

test('the change of a calendar: only the tasks with their own differ from the project', () => {
  const p = plan([step('A', 6), step('B', 6, { calendar_id: 'SAT' }), step('C', 6, { calendar_id: 'gone' })]);
  assert.equal(span(get(p, 'A')), '2026-01-05 2026-01-13');
  assert.equal(span(get(p, 'B')), '2026-01-05 2026-01-11');
  assert.equal(span(get(p, 'C')), span(get(p, 'A')));
});

test('a drag shows what is saved, for each calendar and part of the bar', () => {
  let moved = 0;
  for (let k = 0; k < 150; k++) {
    const p = randomPlan(6);
    for (const s of p.steps) {
      const calendar = C.calendarOf(p, s);
      const linkStart = L.linkedStart(p, s.id);
      for (const mode of ['move', 'resize-start', 'resize-end']) {
        const delta = r(15) - 7;
        const dragged = L.previewBarDrag(s, mode, delta, calendar, linkStart);
        if (dragged === s) continue;
        const shown = L.savedStepDates(p, dragged);
        const saved = L.applyBarDrag(s, mode, dragged.start_date, dragged.duration_days, calendar, linkStart);
        const after = get(plan(p.steps.map((x) => (x.id === s.id ? saved : x))), s.id);
        assert.equal(span(shown), span(after), `${k} ${s.id} ${mode} ${delta}`);
        if (dragged.start_date !== s.start_date) assert.equal(saved.leveling, undefined);
        moved++;
      }
    }
  }
  assert.ok(moved > 1000, String(moved));
});

test('a drag of a free task lands on its own working days', () => {
  const p = plan([step('A', 2, { calendar_id: 'WE', start_date: '2026-01-10' })]);
  const a = L.previewBarDrag(get(p, 'A'), 'move', 7, C.calendarOf(p, get(p, 'A')));
  assert.equal(span(a), '2026-01-17 2026-01-19');
  const longer = L.previewBarDrag(get(p, 'A'), 'resize-end', 7, C.calendarOf(p, get(p, 'A')));
  assert.equal(longer.duration_days, 4, 'two weekends');
});

test('a start by hand ends the levelling delay, a new duration keeps it', () => {
  const leveling = { start_date: '2026-01-12', original_date: '2026-01-05' };
  const p = plan([step('A', 3, { leveling })]);
  const a = get(p, 'A');
  assert.equal(a.start_date, '2026-01-12');
  assert.deepEqual(L.rescheduleStep(a, a.start_date, 5, week).leveling, leveling);
  const moved = L.rescheduleStep(a, '2026-01-07', 3, week);
  assert.equal('leveling' in moved, false);
  assert.equal(get(plan([moved]), 'A').start_date, '2026-01-07', 'also earlier than the delay');
  assert.deepEqual(a.leveling, leveling, 'the task itself is not touched');
});

test('a levelled task put back where its links leave it has neither delay nor constraint', () => {
  const p = plan([
    step('A', 3),
    step('B', 2, { links: [link('A')], leveling: { start_date: '2026-01-19', original_date: '2026-01-08' } })
  ]);
  const b = get(p, 'B');
  assert.equal(b.start_date, '2026-01-19');
  const start = L.linkedStart(p, 'B');
  assert.equal(start, '2026-01-08');
  const back = L.rescheduleStep(b, '2026-01-06', 2, week, start);
  assert.equal(back.constraint, undefined);
  assert.equal(get(plan([get(p, 'A'), back]), 'B').start_date, '2026-01-08');
});

test('every task has a cause for its date, and the other links have slack', () => {
  let levelled = 0;
  for (let k = 0; k < 400; k++) {
    const resolved = S.resolveScheduleDates(randomPlan(12));
    for (const s of resolved.schedule.steps) {
      const e = D.explainStart(resolved, s.id);
      assert.ok(e.drivers.length > 0, `${k} ${s.id}`);
      for (const l of e.slackLinks) {
        const pred = get(resolved.schedule, l.link.pred_id);
        const calendar = C.calendarOf(resolved.schedule, s);
        const from = S.linkCandidateStart(l.link, pred, s.duration_days, calendar);
        const mandatory = s.constraint?.type === 'MSO' || s.constraint?.type === 'MFO';
        if (from > s.start_date && mandatory) continue; // it holds before its links
        assert.ok(l.slackDays > 0 || mandatory, `${k} ${s.id}`);
        assert.equal(l.slackDays, C.diffScheduleDays(from, s.start_date, calendar), `${k} ${s.id}`);
      }
      if (e.drivers.some((d) => d.kind === 'leveling')) levelled++;
    }
  }
  assert.ok(levelled > 100, String(levelled));
});

test('the causes name levelling, the own date and the calendar of the task', () => {
  const kinds = (steps, id) => D.explainStart(S.resolveScheduleDates(plan(steps)), id).drivers.map((d) => d.kind);
  const late = { start_date: '2026-01-12', original_date: '2026-01-05' };
  assert.deepEqual(kinds([step('A', 1, { leveling: late })], 'A'), ['leveling']);
  assert.deepEqual(kinds([step('A', 1, { leveling: { ...late, start_date: '2026-01-02' } })], 'A'), ['own-date']);
  const from = (over) => step('B', 1, { constraint: { type: 'SNET', date: '2026-01-10' }, ...over });
  assert.deepEqual(kinds([from()], 'B'), ['constraint', 'calendar']);
  assert.deepEqual(kinds([from({ calendar_id: 'SAT' })], 'B'), ['constraint'], 'it works on Saturday');
});

test('comparing counts in the calendar of each task and names a change of calendar once', () => {
  const before = plan([step('A', 2, { calendar_id: 'WE', start_date: '2026-01-10' }), step('B', 2)]);
  const after = plan([step('A', 2, { calendar_id: 'WE', start_date: '2026-01-17' }), step('B', 2)]);
  const change = X.compareSchedules(before, after).changes.find((c) => c.stepId === 'A' || c.id === 'A');
  assert.equal(change.startDeltaDays, 2, 'one weekend, not five days');
  const own = plan([step('A', 2, { calendar_id: 'WE', start_date: '2026-01-10' }), step('B', 2, { calendar_id: 'SAT' })]);
  const fields = X.compareSchedules(before, own).changes.map((c) => c.fields);
  assert.deepEqual(fields, [['calendar']]);
  const shorter = { ...before, calendar: { ...week, holidays: ['2026-03-19'] } };
  assert.equal(X.compareSchedules(before, shorter).changes.length, 0, 'the project calendar is not a change of each task');
});

test('delay, planned percentage and late starts use the calendar of the task', () => {
  const p = plan([step('A', 4, { calendar_id: 'WE', start_date: '2026-01-10' })]);
  const planned = { start_date: '2026-01-10', end_date: '2026-01-19', duration_days: 4 };
  const baseline = { name: 'B', steps: { A: planned } };
  assert.equal(K.trackingSummary({ ...p, baseline, status_date: '2026-01-14' }).plannedPercent, 50, 'one of two weekends');
  const late = { ...get(p, 'A'), end_date: '2026-01-26' };
  assert.equal(K.finishVariance(late, baseline, C.calendarOf(p, late)), 2);
  const ctx = { schedule: { ...p, steps: [late], baseline }, stepMatchCounts: {}, today: '2026-01-01' };
  assert.equal(V.isLate(late, ctx), true);
  const moved = plan(K.rescheduleLateStarts({ ...p, status_date: '2026-01-13' }).steps);
  assert.equal(get(moved, 'A').start_date, '2026-01-17', 'its next working day is a Saturday');
});

test('a bulk move counts days of each task, and what it shows is what is saved', () => {
  const p = plan([step('A', 2), step('B', 2, { calendar_id: 'WE', start_date: '2026-01-10' })]);
  const ids = new Set(['A', 'B']);
  const next = bulk(B.shiftSteps(p, ids, 2));
  assert.equal(get(next, 'A').start_date, '2026-01-07');
  assert.equal(get(next, 'B').start_date, '2026-01-17');
  const shown = B.previewShift(p.steps, ids, 2, p);
  for (const id of ids) assert.equal(shown.get(id).start_date, get(next, id).start_date, id);
});

test('a bulk move ends the delay of the levelled tasks it moves, also when their date stays', () => {
  const leveling = { start_date: '2026-01-12', original_date: '2026-01-05' };
  const p = plan([step('A', 2, { leveling }), step('B', 2, { links: [link('A')] })]);
  const next = bulk(B.shiftSteps(p, new Set(['A']), -2));
  assert.equal(get(next, 'A').start_date, '2026-01-08');
  assert.equal(get(next, 'A').leveling, undefined);
});

test('the calendar is given to several tasks and taken away', () => {
  const p = plan([step('A', 6), step('B', 6)]);
  const both = new Set(['A', 'B']);
  const next = bulk(B.changeSteps(p, both, { field: 'calendar', value: 'SAT' }));
  assert.deepEqual(next.steps.map((s) => s.end_date), ['2026-01-11', '2026-01-11']);
  assert.deepEqual(bulk(B.changeSteps(next, both, { field: 'calendar', value: '' })).steps.map(span), p.steps.map(span));
});

test('pasted tasks find their calendar by name, and lose the one that the plan lacks', () => {
  const p = plan([step('A', 2, { calendar_id: 'SAT' }), step('B', 2, { calendar_id: 'WE' })]);
  const clip = B.tasksToClipboard(p.steps, new Set(['A', 'B']), p);
  const paste = (target) => {
    const next = B.pasteSteps([], B.tasksFromClipboard(clip.tasks, target), new Set(), new Set(), undefined, target);
    return [next.steps.map((s) => s.calendar_id), next.incomplete];
  };
  assert.deepEqual(paste(p), [['SAT', 'WE'], 0]);
  assert.deepEqual(paste({}), [[undefined, undefined], 2]);
  const other = { calendars: [{ ...calendars[0], id: 'C1' }, { ...calendars[1], id: 'SAT', name: 'Otro' }] };
  assert.deepEqual(paste(other), [['C1', undefined], 1], 'the same id is another calendar there');
  const renamed = { calendars: [{ ...calendars[0], id: 'SAT', name: 'Otro' }] };
  assert.deepEqual(paste(renamed), [[undefined, undefined], 2]);
});

test('a copy is not levelled', () => {
  const p = plan([step('A', 2, { leveling: { start_date: '2026-01-12', original_date: '2026-01-05' } })]);
  const copy = B.pasteSteps(p.steps, p.steps, new Set(), new Set(), undefined, p).steps[1];
  assert.equal(copy.leveling, undefined);
  assert.equal(copy.start_date, '2026-01-12');
});

test('deleting a calendar in use gives its tasks that of the project, in one undo step', () => {
  const store = createSchedule4dStore();
  store.hydrate(plan([step('A', 6, { calendar_id: 'SAT' }), step('B', 6, { calendar_id: 'WE' })]));
  const now = () => store.getState().schedule;
  store.setCalendars(calendars.filter((c) => c.id !== 'SAT'));
  assert.equal(get(now(), 'A').calendar_id, undefined);
  assert.equal(get(now(), 'A').end_date, '2026-01-13');
  assert.equal(get(now(), 'B').calendar_id, 'WE');
  store.undo();
  assert.equal(now().calendars.length, 3);
  assert.equal(get(now(), 'A').calendar_id, 'SAT');
  assert.equal(get(now(), 'A').end_date, '2026-01-11');
});

test('a row is shaded with the days of its task', () => {
  const p = plan([step('A', 2), step('B', 2, { calendar_id: 'SAT' }), step('C', 2, { calendar_id: 'ALL' })]);
  const scale = L.createGanttScale({ zoom: 'day', minDate: '2026-01-05', maxDate: '2026-01-19', viewportWidth: 400 });
  assert.equal(L.buildRowShading(scale, p, get(p, 'A')), null);
  const sundays = L.buildRowShading(scale, p, get(p, 'B'));
  assert.ok(sundays.length > 0 && sundays.every((x) => new Date(`${x.date}T00:00Z`).getUTCDay() === 0 && x.width === scale.pxPerDay));
  assert.deepEqual(L.buildRowShading(scale, p, get(p, 'C')), []);
});

test('the calendar column shows and orders by name', () => {
  const p = plan([step('A', 2), step('B', 2, { calendar_id: 'SAT' }), step('C', 2, { calendar_id: 'WE' })]);
  assert.equal(V.calendarName(p, get(p, 'A')), undefined);
  const order = V.compareSteps({ key: 'calendar', descending: false }, { schedule: p, stepMatchCounts: {}, today: '2026-01-01' }, 'es');
  assert.deepEqual([...p.steps].sort(order).map((s) => s.id), ['C', 'B', 'A']);
});

test('the print shades the row of a task with its own calendar', () => {
  const page = (id) =>
    P.ganttToSvgPages(plan([step('A', 10), step('B', 10, { calendar_id: id })]), { paper: 'A4', locale: 'es' }).join('');
  const shades = (svg) => svg.split('#f1f5f9').length;
  assert.equal(page('gone'), page(undefined));
  assert.ok(shades(page('SAT')) > shades(page(undefined)));
  assert.equal(shades(page('ALL')), shades(page(undefined)));
  assert.notEqual(page('ALL'), page(undefined));
});

console.log(`${passed} passed${process.exitCode ? ', some failed' : ''}`);
