// C10: task calendars in the engine, resources in the plan, `placeStep` and levelling delays.
// Run: node --experimental-strip-types test/t211-resources-contracts-test.mjs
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
const T = await import('../src/domain/schedule4d/types.ts');
const R = await import('../src/domain/schedule4d/resources.ts');
const { rescheduleLateStarts } = await import('../src/domain/schedule4d/tracking.ts');
const { parseScheduleJson, serializeScheduleJson } = await import('../src/domain/schedule4d/exchange.ts');
const { sanitizeSchedule4dPayload, SESSION_SCHEMA_VERSION } = await import('../src/infrastructure/storage/sessionDb.ts');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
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
const plan = (steps, extra = {}) => ({
  version: '1.0', project_name: 'x', start_date: '2026-01-05', calendar: week, calendars, steps, ...extra
});
const dates = (p) => Object.fromEntries(S.resolveScheduleDates(p).schedule.steps.map((s) => [s.id, `${s.start_date} ${s.end_date}`]));

let seed = 11;
const r = (n) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor(seed / 65536) % n;
};
const day = () => S.addDaysIso('2026-01-01', r(60));
function randomPlan(n, { limits = true, milestones = true } = {}) {
  const steps = [];
  for (let i = 0; i < n; i++) {
    const links = [];
    for (let k = i > 0 ? r(3) : 0; k > 0; k--) links.push(link(`s${r(i)}`, ['FS', 'SS', 'FF', 'SF'][r(4)], r(9) - 4));
    const s = step(`s${i}`, milestones && r(6) === 0 ? 0 : 1 + r(9), { start_date: day(), links });
    if (r(4) > 0) s.calendar_id = ['SAT', 'WE', 'ALL'][r(3)];
    if (limits) {
      if (r(4) === 0) s.constraint = { type: ['SNET', 'SNLT', 'FNET', 'FNLT', 'MSO', 'MFO'][r(6)], date: day() };
      if (r(8) === 0) Object.assign(s, { actual_start: day(), percent_complete: r(100) });
      if (r(4) === 0) s.leveling = { start_date: day(), original_date: s.start_date };
    }
    steps.push(s);
  }
  return plan(steps, { calendar: { ...week, holidays: [day(), day()] } });
}

await test('a task follows its own calendar, and the project one when it has none or it was deleted', () => {
  assert.equal(C.calendarOf(plan([]), {}), week);
  assert.equal(C.calendarOf(plan([]), { calendar_id: 'WE' }), calendars[1]);
  assert.equal(C.calendarOf(plan([]), { calendar_id: 'gone' }), week);
  assert.deepEqual(
    dates(plan([step('own', 6, { calendar_id: 'SAT' }), step('none', 6), step('gone', 6, { calendar_id: 'gone' }), step('we', 3, { calendar_id: 'WE' })])),
    { own: '2026-01-05 2026-01-11', none: '2026-01-05 2026-01-13', gone: '2026-01-05 2026-01-13', we: '2026-01-10 2026-01-18' }
  );
});

await test('the lag of a link counts in the calendar of the successor', () => {
  // A ends on Friday 9: two working days later is Wednesday; two days of any kind, Sunday.
  const p = plan([step('A', 5), step('B', 1, { links: [link('A', 'FS', 2)] }), step('C', 1, { links: [link('A', 'FS', 2)], calendar_id: 'ALL' })]);
  assert.deepEqual(dates(p), { A: '2026-01-05 2026-01-10', B: '2026-01-14 2026-01-15', C: '2026-01-12 2026-01-13' });
});

await test('float counts in the days of each task and reaches across calendars', () => {
  // A works every day and ends on Thursday 8; B cannot start until Monday, so A may take Friday to Sunday.
  const { cpmByStepId: cpm } = S.resolveScheduleDates(plan([step('A', 4, { calendar_id: 'ALL' }), step('X', 5), step('B', 5, { links: [link('A'), link('X')] })]));
  assert.deepEqual([cpm.A.totalFloatDays, cpm.A.freeFloatDays, cpm.X.totalFloatDays, cpm.B.totalFloatDays], [3, 3, 0, 0]);
});

await test('calendars with the same days give the same result as the project one, however they are written', () => {
  const same = [{ id: 'S', name: 'S', mode: 'workdays', workdays: [5, 4, 3, 2, 1], holidays: ['2026-01-20', '2026-01-06'] }];
  for (let i = 0; i < 400; i++) {
    const base = { ...randomPlan(2 + r(10)), calendar: { ...week, holidays: ['2026-01-06', '2026-01-20'] }, calendars: undefined };
    base.steps = base.steps.map(({ calendar_id: _, ...s }) => s);
    const named = { ...base, calendars: same, steps: base.steps.map((s) => ({ ...s, calendar_id: 'S' })) };
    const [a, b] = [S.resolveScheduleDates(base), S.resolveScheduleDates(named)];
    assert.deepEqual(b.cpmByStepId, a.cpmByStepId);
    assert.deepEqual(dates(named), dates(base));
  }
});

await test('delaying a task by its float does not move the end, and by its free float moves no other task', () => {
  const finishOf = (res) => res.maxDate;
  let checked = 0;
  for (let i = 0; i < 400; i++) {
    const p = randomPlan(2 + r(8), { limits: false });
    const before = S.resolveScheduleDates(p);
    for (const s of before.schedule.steps) {
      const cpm = before.cpmByStepId[s.id];
      const delayed = (date) =>
        S.resolveScheduleDates({ ...p, steps: p.steps.map((x) => (x.id === s.id ? { ...x, leveling: { start_date: date, original_date: x.start_date } } : x)) });
      const label = `${JSON.stringify(p)} ${s.id} ${JSON.stringify(cpm)}`;
      if (cpm.lateStart > s.start_date) assert.equal(finishOf(delayed(cpm.lateStart)), before.maxDate, label);
      if (cpm.freeFloatDays > 0) {
        const cal = C.calendarOf(before.schedule, s);
        // The first date that uses up the float: a milestone may stay on a day off.
        let date = s.start_date;
        while (C.diffScheduleDays(s.start_date, date, cal) < cpm.freeFloatDays) date = S.addDaysIso(date, 1);
        const after = delayed(date);
        for (const o of after.schedule.steps) {
          if (o.id === s.id) continue;
          assert.equal(o.start_date, before.schedule.steps.find((x) => x.id === o.id).start_date, label);
        }
      }
      checked++;
    }
  }
  assert.ok(checked > 1000);
});

await test('a lag before a milestone whose latest date is a day off does not lengthen the float', () => {
  // The work ends on Friday 16, so M may wait until Saturday 17. The last day of A can be Wednesday 14:
  // with Thursday 15, the working day of lag would take M to Monday 19.
  const p = plan([step('X', 10), step('A', 2), step('M', 0, { links: [link('A', 'FS', 1)] })]);
  const { cpmByStepId: cpm, maxDate } = S.resolveScheduleDates(p);
  assert.equal(maxDate, '2026-01-17');
  const later = (duration) => S.resolveScheduleDates({ ...p, steps: p.steps.map((s) => (s.id === 'A' ? { ...s, duration_days: duration } : s)) }).maxDate;
  assert.deepEqual([later(8), later(9)], ['2026-01-17', '2026-01-19']);
  assert.deepEqual([cpm.M.lateStart, cpm.A.lateFinish, cpm.A.totalFloatDays], ['2026-01-17', '2026-01-15', 6]);
});

await test('placeStep gives the dates of the engine, task by task', () => {
  for (let i = 0; i < 400; i++) {
    const { schedule } = S.resolveScheduleDates(randomPlan(2 + r(10)));
    const byId = new Map(schedule.steps.map((s) => [s.id, s]));
    for (const s of schedule.steps) {
      assert.deepEqual(S.placeStep(schedule, s, (id) => byId.get(id)), { start_date: s.start_date, end_date: s.end_date });
    }
  }
});

await test('placeStep delays with notBefore, on a working day, but not a started or mandatory task', () => {
  const p = plan([]);
  const start = (s) => S.placeStep(p, s, () => undefined, '2026-01-17').start_date;
  assert.equal(start(step('a', 2)), '2026-01-19');
  assert.equal(start(step('a', 2, { calendar_id: 'WE' })), '2026-01-17');
  assert.equal(start(step('a', 2, { start_date: '2026-02-02' })), '2026-02-02');
  assert.equal(start(step('a', 2, { actual_start: '2026-01-07' })), '2026-01-07');
  assert.equal(start(step('a', 2, { constraint: { type: 'MSO', date: '2026-01-08' } })), '2026-01-08');
});

await test('levelling only delays, survives a second calculation, and goes away without a trace', () => {
  const leveling = { start_date: '2026-01-14', original_date: '2026-01-05' };
  const once = S.resolveScheduleDates(plan([step('A', 2, { leveling }), step('B', 1, { links: [link('A')] })])).schedule;
  assert.deepEqual(dates(once), { A: '2026-01-14 2026-01-16', B: '2026-01-16 2026-01-17' });
  assert.deepEqual(dates({ ...once, steps: once.steps.map(T.withoutLeveling) }), { A: '2026-01-05 2026-01-07', B: '2026-01-07 2026-01-08' });
  assert.equal(dates(plan([step('A', 2, { leveling: { start_date: '2026-01-02', original_date: '2026-01-05' } })])).A, '2026-01-05 2026-01-07');
  assert.equal(dates(plan([step('A', 2, { leveling, actual_start: '2026-01-06' })])).A.slice(0, 10), '2026-01-06');
  assert.equal(dates(plan([step('A', 2, { leveling, constraint: { type: 'MSO', date: '2026-01-07' } })])).A.slice(0, 10), '2026-01-07');
});

await test('late work with a levelling delay moves after the status date', () => {
  const p = plan([step('A', 2, { leveling: { start_date: '2026-01-07', original_date: '2026-01-05' } })], { status_date: '2026-01-15' });
  const [a] = rescheduleLateStarts(p).steps;
  assert.deepEqual([a.start_date, a.leveling], ['2026-01-16', undefined]);
});

await test('a task asks for its assignments and the crews of its production, once per resource', () => {
  const resources = [{ id: 'R1', name: 'Encofradores', kind: 'crew', units: 2 }, { id: 'G', name: 'Grúa', kind: 'machine', units: 1 }];
  const production = { measure: 'volume', rate_per_day: 10, crews: 1.5, quantity: 0, crew_id: 'R1' };
  const assignments = [{ resource_id: 'G', units: 1 }, { resource_id: 'R1', units: 0.5 }, { resource_id: 'gone', units: 3 }];
  assert.deepEqual(R.demandOf({ resources }, { assignments, production }), [{ resource_id: 'G', units: 1 }, { resource_id: 'R1', units: 2 }]);
  assert.deepEqual(R.demandOf({}, { assignments, production }), []);
});

await test('availability changes on its dates, in any order', () => {
  const crew = { id: 'R', name: 'R', kind: 'crew', units: 2, availability: [{ from_date: '2026-03-01', units: 0 }, { from_date: '2026-02-01', units: 3 }] };
  assert.deepEqual(['2026-01-31', '2026-02-01', '2026-02-28', '2026-03-01'].map((d) => R.unitsOn(crew, d)), [2, 3, 3, 0]);
});

const full = () =>
  S.resolveScheduleDates(
    plan(
      [
        step('A', 2, {
          calendar_id: 'WE',
          assignments: [{ resource_id: 'R1', units: 0.5 }],
          leveling: { start_date: '2026-01-17', original_date: '2026-01-05' },
          production: { measure: 'volume', rate_per_day: 10, crews: 2, quantity: 5, crew_id: 'R1' }
        })
      ],
      { resources: [{ id: 'R1', name: 'Encofradores', kind: 'crew', units: 2, availability: [{ from_date: '2026-02-01', units: 1 }] }] }
    )
  ).schedule;

await test('JSON and the saved session keep calendars, resources, assignments and levelling', () => {
  const s = full();
  assert.deepEqual([s.calendars.length, s.resources.length], [3, 1]);
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(parseScheduleJson(serializeScheduleJson(s))), plain(s));
  assert.deepEqual(plain(sanitizeSchedule4dPayload({ version: SESSION_SCHEMA_VERSION, data: { schedule: s } }).schedule), plain(s));
});

await test('a JSON file with something wrong loses that and not the plan', () => {
  const raw = JSON.parse(serializeScheduleJson(full()));
  raw.calendars = [{ id: 7, mode: 'workdays' }, { id: 'X', mode: 'nights' }, 'x', null, { ...calendars[1] }, { ...calendars[1], name: 'again' }];
  raw.resources.push({ id: 'R2', name: 'x', kind: 'material', units: 1 }, { id: 'R3', kind: 'crew', units: -1 });
  raw.steps[0].assignments.push({ resource_id: 'R1', units: 'two' }, null);
  raw.steps[0].leveling = { start_date: 'soon' };
  const s = parseScheduleJson(JSON.stringify(raw));
  assert.deepEqual(s.calendars.map((c) => [c.id, c.name]), [['7', '7'], ['WE', 'Cortes de vía']]);
  assert.deepEqual(s.resources.map((x) => x.id), ['R1']);
  assert.deepEqual([s.steps[0].assignments, s.steps[0].leveling], [[{ resource_id: 'R1', units: 0.5 }], undefined]);
});

await test('invalid resources, calendars and references are refused', () => {
  const ok = (over) => T.isValidConstructionSchedule({ ...full(), ...over });
  const crew = { id: 'R1', name: 'R', kind: 'crew', units: 1 };
  const withStep = (over) => ({ steps: [{ ...full().steps[0], ...over }] });
  assert.equal(ok({}), true);
  assert.equal(ok({ resources: [crew, crew] }), false);
  assert.equal(ok({ resources: [{ ...crew, units: -1 }] }), false);
  assert.equal(ok({ resources: [{ ...crew, availability: [{ from_date: '2026-02-30', units: 1 }] }] }), false);
  assert.equal(ok({ calendars: [{ mode: 'workdays', name: 'x' }] }), false);
  assert.equal(ok(withStep({ calendar_id: 3 })), false);
  assert.equal(ok(withStep({ assignments: [{ resource_id: '', units: 1 }] })), false);
  assert.equal(ok(withStep({ leveling: { start_date: '2026-01-05' } })), false);
});

await test('2,000 tasks with four calendars resolve in under two seconds', () => {
  const p = randomPlan(2000, { limits: false });
  const from = performance.now();
  S.resolveScheduleDates(p);
  const ms = performance.now() - from;
  assert.ok(ms < 2000, `${Math.round(ms)} ms`);
  console.log(`  ${Math.round(ms)} ms`);
});

if (process.exitCode) console.error('t211 FAILED');
else console.log(`t211 PASSED (${passed})`);
