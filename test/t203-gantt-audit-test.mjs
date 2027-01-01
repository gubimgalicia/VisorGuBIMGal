// Regression tests of the Gantt audit: imports, bar drags, ids, installation data and P6 days left.
// Run: node --experimental-strip-types test/t203-gantt-audit-test.mjs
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

const { sanitizeSchedule4dPayload, SESSION_SCHEMA_VERSION } = await import('../src/infrastructure/storage/sessionDb.ts');
const X = await import('../src/domain/schedule4d/exchange.ts');
const { parseXer } = await import('../src/domain/schedule4d/exchangeXer.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { withPercent } = await import('../src/domain/schedule4d/tracking.ts');
const { addWorkDuration, diffScheduleDays, subtractWorkDuration } = await import('../src/domain/schedule4d/calendar.ts');
const { isEquipmentActiveOnDate } = await import('../src/domain/schedule4d/constructabilityDefaults.ts');
const { checkScheduleHealth } = await import('../src/domain/schedule4d/scheduleHealth.ts');
const { isValidConstructionSchedule, isValidIsoDate } = await import('../src/domain/schedule4d/types.ts');
const L = await import('../src/ui/components/gantt/ganttLayout.ts');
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

const step = (id, over = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: 5, start_date: '2026-01-05', end_date: '2026-01-10',
  depends_on: [], lag_days: 0, ifc_guids: [], ...over
});
const plan = (steps, over = {}) =>
  resolveScheduleDates({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps, ...over }).schedule;
const dates = (s) => [s.start_date, s.end_date];

test('CSV files separated by semicolons or tabs are read like those with commas', () => {
  const rows = [
    ['id', 'name', 'phase', 'start_date', 'duration_days', 'depends_on', 'notes'],
    ['A', 'Dig', 'Ground', '05/01/2026', '5', '', 'one, two'],
    ['B', 'Pour', 'Ground', '2026-01-05', '3', 'A', '']
  ];
  for (const sep of [';', '\t', ',']) {
    const text = rows.map((r) => r.map((c) => (c.includes(sep) ? `"${c}"` : c)).join(sep)).join('\r\n');
    const { steps } = X.parseScheduleCsv(text);
    assert.deepEqual(steps.map((s) => [s.id, s.name, ...dates(s)]), [
      ['A', 'Dig', '2026-01-05', '2026-01-10'],
      ['B', 'Pour', '2026-01-10', '2026-01-13']
    ]);
    assert.equal(steps[0].notes, 'one, two');
  }
  const linked = X.parseScheduleCsv('id;name;depends_on\nA;a;\nB;b;\nC;c;"A;B:SS+2"');
  assert.deepEqual(linked.steps[2].links.map((l) => [l.pred_id, l.type, l.lag_days]), [['A', 'FS', 0], ['B', 'SS', 2]]);
});

test('files without tasks are refused instead of emptying the plan', () => {
  for (const text of ['{"foo":1}', '{"steps":[]}', '[]', '{"steps":[1]}']) assert.throws(() => X.parseScheduleJson(text), text);
  assert.throws(() => X.parseMsProjectXml('<Project><Name>x</Name></Project>'));
  assert.throws(() => X.parseScheduleCsv('city,people\nLugo,98000'));
});

test('the task form keeps the installation data it does not show', () => {
  const now = { method: 'precast', approach_distance_m: 7, clearance_m: 0, rotation_deg: -45 };
  assert.deepEqual(L.mergeInstall(now, { method: 'precast', rotation_deg: -45 }), now);
  assert.deepEqual(L.mergeInstall(now, {}), { approach_distance_m: 7, clearance_m: 0 }, 'fields cleared in the form go');
  assert.equal(L.mergeInstall({ method: 'precast' }, {}), undefined);
  assert.equal(L.mergeInstall(undefined, {}), undefined);
});

test('dragging the finish leaves the start alone, whatever the constraint', () => {
  for (const calendar of [undefined, { mode: 'workdays' }]) {
    for (const type of [undefined, 'SNET', 'SNLT', 'FNET', 'FNLT', 'MSO', 'MFO']) {
      const date = type?.startsWith('F') || type === 'MFO' ? '2026-01-09' : '2026-01-05';
      const s = plan([step('A', type ? { constraint: { type, date } } : {})], { calendar });
      for (const delta of [4, -2]) {
        const shown = L.previewBarDrag(s.steps[0], 'resize-end', delta, calendar);
        const applied = L.applyBarDrag(s.steps[0], 'resize-end', shown.start_date, shown.duration_days, calendar);
        assert.deepEqual(applied, shown);
        assert.equal(applied.constraint?.type, type);
        const after = plan([applied], { calendar }).steps[0];
        assert.deepEqual(dates(after), dates(shown), `${type} ${delta}`);
        assert.equal(after.start_date, '2026-01-05');
      }
    }
  }
});

test('new and pasted tasks do not take the id of a deleted task of the baseline', () => {
  const planned = { start_date: '2026-06-01', end_date: '2026-06-06', duration_days: 5 };
  const baseline = { steps: { T1: planned, T2: planned, T3: planned } };
  const steps = [step('T1'), step('T2')];
  assert.equal(L.newStepId(steps, baseline), 'T4');
  assert.deepEqual(pasteSteps(steps, steps, new Set(), new Set(), baseline).added, ['T4', 'T5']);
});

const xer = (type, physical, target, remaining) =>
  parseXer([
    '%T\tPROJECT', '%F\tproj_id\tproj_short_name\tlast_recalc_date', '%R\t1\tN\t2026-01-12 08:00',
    '%T\tTASK',
    '%F\ttask_id\tproj_id\ttask_type\ttask_code\ttask_name\tstatus_code\tcomplete_pct_type\tphys_complete_pct\ttarget_drtn_hr_cnt\tremain_drtn_hr_cnt\tact_start_date',
    `%R\t1\t1\tTT_Task\tA\tA\tTK_Active\t${type}\t${physical}\t${target}\t${remaining}\t2026-01-05 08:00`, '%E'
  ].join('\r\n')).schedule;

test('a P6 task under way finishes after its days left, not after those of its percentage', () => {
  const overrun = xer('CP_Drtn', 0, 80, 160);
  const physical = xer('CP_Phys', 80, 80, 40);
  // No calendar in the file: every day counts, from the data date.
  assert.deepEqual([overrun.steps[0].end_date, overrun.steps[0].duration_days], ['2026-02-01', 10]);
  assert.deepEqual([physical.steps[0].end_date, physical.steps[0].percent_complete], ['2026-01-17', 80]);
  assert.equal(xer('CP_Drtn', 0, 80, 40).steps[0].remaining_days, undefined, 'the percentage already says it');

  for (const s of [overrun, physical]) {
    assert.ok(isValidConstructionSchedule(s));
    const pick = (p) => [p.steps[0].remaining_days, p.steps[0].percent_complete, p.steps[0].duration_days, ...dates(p.steps[0])];
    assert.deepEqual(pick(X.parseScheduleJson(X.serializeScheduleJson(s))), pick(s));
    assert.deepEqual(pick(X.parseMsProjectXml(X.exportMsProjectXml(s))), pick(s));
    const csv = X.parseScheduleCsv(X.exportScheduleCsv(s));
    assert.deepEqual(pick(plan(csv.steps, { status_date: s.status_date })), pick(s));
  }

  // From here on the percentage given by the user decides, and a longer task has more left.
  assert.equal(plan([withPercent(overrun.steps[0], 50)], { status_date: '2026-01-11' }).steps[0].end_date, '2026-01-17');
  const longer = L.rescheduleStep(overrun.steps[0], '2026-01-05', 12);
  assert.equal(plan([longer], { status_date: '2026-01-11' }).steps[0].end_date, '2026-02-03');
  assert.equal(longer.end_date, '2026-02-03');
});

test('progress on a task planned for later starts it on the status date', () => {
  const s = plan([step('A', { start_date: '2026-02-02' })], { status_date: '2026-01-10' });
  const half = withPercent(s.steps[0], 50, s.status_date);
  assert.deepEqual([half.actual_start, half.actual_finish], ['2026-01-10', undefined]);
  const done = withPercent(s.steps[0], 100, s.status_date);
  assert.deepEqual([done.actual_start, done.actual_finish], ['2026-01-10', '2026-01-10']);
  for (const a of [half, done]) {
    assert.ok(!checkScheduleHealth({ ...s, steps: [a] }).some((f) => f.check === 'invalid-actual'));
  }
  assert.equal(withPercent(s.steps[0], 50).actual_start, '2026-02-02', 'without a status date');
});

test('very long tasks count working days to the end, as the chart does', () => {
  for (const [days, workdays] of [[2700, [1, 2, 3, 4, 5]], [600, [1]]]) {
    const calendar = { mode: 'workdays', workdays };
    const end = addWorkDuration('2026-01-05', days, calendar);
    assert.equal(diffScheduleDays('2026-01-05', end, calendar), days);
    assert.equal(end, L.addScheduleDays('2026-01-05', days, calendar));
    assert.equal(subtractWorkDuration(end, days, calendar), '2026-01-05');
  }
});

test('links survive a CSV whatever the ids contain, and JSON ids may be numbers', () => {
  const ids = ['A;1', 'A,1', 'A:1', 'A:SS', 'A"x', '"q"', '1.2', 'A;b:FF+3'];
  for (const [type, lag] of [['FS', 0], ['FS', 2], ['SS', -1]]) {
    const links = ids.map((pred_id) => ({ pred_id, type, lag_days: lag }));
    const s = plan([...ids.map((id) => step(id)), step('Z', { links })]);
    const back = X.parseScheduleCsv(X.exportScheduleCsv(s)).steps.at(-1);
    assert.deepEqual(back.links, links);
  }
  const { steps } = X.parseScheduleJson(JSON.stringify({ steps: [
    { ...step('x'), id: 10 }, { ...step('y'), id: 20, depends_on: [10] }, { ...step('z'), id: 30, links: [{ pred_id: 20, type: 'FS' }] }
  ] }));
  assert.deepEqual(steps.map((s) => [s.id, s.start_date]), [['10', '2026-01-05'], ['20', '2026-01-10'], ['30', '2026-01-15']]);
});

test('XML and CSV keep how a crew advances', () => {
  const s = plan([step('A'), step('B', { station_advance: 'backward' }), step('C', { station_advance: 'fixed' })]);
  for (const back of [X.parseMsProjectXml(X.exportMsProjectXml(s)), X.parseScheduleCsv(X.exportScheduleCsv(s))]) {
    assert.deepEqual(back.steps.map((x) => x.station_advance), [undefined, 'backward', 'fixed']);
  }
  assert.ok(!X.exportScheduleCsv(plan([step('A')])).includes('station_advance'));
});

const msp = (tasks, calendars = '') =>
  X.parseMsProjectXmlDetailed(`<Project><StartDate>2026-01-05T08:00:00</StartDate>${calendars}<Tasks>${tasks}</Tasks></Project>`);
const mspTask = (uid, start, finish, extra = '') =>
  `<Task><UID>${uid}</UID><Name>t${uid}</Name><OutlineLevel>1</OutlineLevel><Start>${start}</Start><Finish>${finish}</Finish>${extra}</Task>`;

test('an MS Project task without a duration takes it from its dates', () => {
  const tasks =
    mspTask(1, '2026-01-05T08:00:00', '2026-01-05T17:00:00') + mspTask(2, '2026-01-05T08:00:00', '2026-01-16T17:00:00') +
    mspTask(3, '2026-01-05T08:00:00', '2026-01-05T08:00:00') + mspTask(4, '2026-01-05T08:00:00', '2026-01-10T08:00:00') +
    mspTask(5, '2026-01-05T08:00:00', '2026-01-09T17:00:00', '<PercentComplete>100</PercentComplete>');
  const days = (r) => r.schedule.steps.map((s) => s.duration_days);
  const plain = msp(tasks);
  assert.deepEqual(days(plain), [1, 12, 0, 5, 5]);
  assert.equal(plain.schedule.steps[4].actual_finish, '2026-01-09');
  const week = [1, 2, 3, 4, 5, 6, 7].map((d) => `<WeekDay><DayType>${d}</DayType><DayWorking>${d > 1 && d < 7 ? 1 : 0}</DayWorking></WeekDay>`).join('');
  const calendars = `<Calendars><Calendar><UID>1</UID><IsBaseCalendar>1</IsBaseCalendar><WeekDays>${week}</WeekDays></Calendar></Calendars>`;
  assert.deepEqual(days(msp(tasks, calendars)), [1, 10, 0, 5, 5]);
});

test('inactive MS Project tasks are left out and counted', () => {
  const dur = '<Duration>PT40H0M0S</Duration>';
  const link = '<PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type></PredecessorLink>';
  const { schedule, warnings } = msp(
    mspTask(1, '2026-01-05T08:00:00', '2026-01-09T17:00:00', `${dur}<Active>0</Active>`) +
    mspTask(2, '2026-01-07T08:00:00', '2026-01-11T17:00:00', `${dur}<Active>1</Active>${link}`)
  );
  assert.deepEqual(schedule.steps.map((s) => [s.name, s.start_date, s.links.length]), [['t2', '2026-01-07', 0]]);
  assert.deepEqual([warnings.inactiveTasks, warnings.summaryLinks, warnings.movedTasks], [1, 0, []]);
});

test('moving a linked task keeps its "no later than" limit as a deadline', () => {
  for (const calendar of [undefined, { mode: 'workdays' }]) {
    const links = [{ pred_id: 'A', type: 'FS', lag_days: 0 }];
    const s = plan([step('A'), step('B', { links, constraint: { type: 'SNLT', date: '2026-01-14' } })], { calendar });
    const moved = L.rescheduleStep(s.steps[1], '2026-01-21', 5, calendar, L.linkedStart(s, 'B'));
    assert.deepEqual(moved.constraint, { type: 'SNET', date: '2026-01-21' });
    const { cpmByStepId } = resolveScheduleDates({ ...s, steps: [s.steps[0], moved] });
    assert.equal(cpmByStepId.B.totalFloatDays, calendar ? -5 : -7, 'late against the 14th');
  }
  const tight = { ...step('B', { links: [{ pred_id: 'A', type: 'FS', lag_days: 0 }] }), deadline: '2026-01-30', constraint: { type: 'FNLT', date: '2026-01-20' } };
  assert.equal(L.rescheduleStep(tight, '2026-01-12', 5).deadline, '2026-01-20', 'the tighter limit wins');
});

test('impossible dates are refused, and roll over in files and saved sessions', () => {
  for (const d of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-13-01', '2026-01-00', '2026-01-32']) assert.ok(!isValidIsoDate(d), d);
  for (const d of ['2026-02-28', '2028-02-29', '2026-12-31', '1999-01-01']) assert.ok(isValidIsoDate(d), d);
  const raw = { start_date: '2026-01-05', calendar: { mode: 'workdays', holidays: ['2026-02-30'] }, steps: [step('A', { name: '2026-02-30', start_date: '2026-02-30', deadline: '2026-04-31' })] };
  const read = X.parseScheduleJson(JSON.stringify(raw));
  assert.deepEqual([read.steps[0].name, read.steps[0].deadline, read.calendar.holidays], ['2026-02-30', '2026-05-01', ['2026-03-02']]);
  assert.equal(read.steps[0].start_date, '2026-03-03', 'the 2nd is that holiday');
  const saved = sanitizeSchedule4dPayload({ version: SESSION_SCHEMA_VERSION, data: { schedule: { version: '1.0', project_name: 'x', ...raw } } });
  assert.equal(saved?.schedule.steps[0].start_date, '2026-03-02', 'the saved plan is not lost');
  assert.equal(X.parseScheduleCsv('id,name,start_date\nA,a,31/04/2026').steps[0].start_date, '2026-05-01');
});

test('dragging the finish leaves an FNET that the links already meet', () => {
  const links = [{ pred_id: 'A', type: 'FS', lag_days: 0 }];
  const drag = (date, delta) => {
    const s = plan([step('A', { duration_days: 10 }), step('B', { links, constraint: { type: 'FNET', date } })]);
    const linkStart = L.linkedStart(s, 'B');
    const shown = L.previewBarDrag(s.steps[1], 'resize-end', delta, undefined, linkStart);
    const applied = L.applyBarDrag(s.steps[1], 'resize-end', shown.start_date, shown.duration_days, undefined, linkStart);
    assert.deepEqual(applied, shown);
    const after = plan([s.steps[0], applied]);
    assert.deepEqual(dates(after.steps[1]), dates(shown));
    return after;
  };
  const met = drag('2026-01-12', 3);
  assert.deepEqual([met.steps[1].constraint.date, ...dates(met.steps[1])], ['2026-01-12', '2026-01-15', '2026-01-23']);
  const earlier = plan([{ ...met.steps[0], duration_days: 3 }, met.steps[1]]);
  assert.equal(earlier.steps[1].start_date, '2026-01-08', 'it still follows its predecessor');
  assert.equal(drag('2026-01-18', -3).steps[1].constraint.date, '2026-01-16', 'shortened past its date');
  assert.equal(drag('2026-01-25', 3).steps[1].constraint.date, '2026-01-28', 'the date was holding it');
});

test('the drag preview shows the dates the schedule will give the task', () => {
  const drag = (over, delta, more = {}) => {
    const s = plan([step('A', { duration_days: 10 }), step('B', over)], more);
    const linkStart = L.linkedStart(s, 'B');
    const next = L.previewBarDrag(s.steps[1], 'resize-end', delta, s.calendar, linkStart);
    const shown = L.savedStepDates(s, next);
    const applied = L.applyBarDrag(s.steps[1], 'resize-end', next.start_date, next.duration_days, s.calendar, linkStart);
    assert.deepEqual(dates(plan([s.steps[0], applied], more).steps[1]), dates(shown));
    assert.equal(shown.duration_days, next.duration_days);
    return dates(shown);
  };
  // The finish is tied, so a longer task starts earlier.
  assert.deepEqual(drag({ links: [{ pred_id: 'A', type: 'FF', lag_days: 0 }] }, 2), ['2026-01-08', '2026-01-15']);
  assert.deepEqual(drag({ links: [{ pred_id: 'A', type: 'SF', lag_days: 8 }] }, 2), ['2026-01-06', '2026-01-13']);
  // Half done: the finish goes where it is dragged, not only by the half that the percentage leaves.
  const half = { duration_days: 10, actual_start: '2026-01-05', percent_complete: 50 };
  assert.deepEqual(drag(half, 0, { status_date: '2026-01-09' }), ['2026-01-05', '2026-01-15']);
  assert.deepEqual(drag(half, 4, { status_date: '2026-01-09' }), ['2026-01-05', '2026-01-19']);
});

test('impossible dates roll over in equipment and in the calendar note of older XML files', () => {
  const crane = {
    id: 'E', name: 'E', kind: 'mobile-crane', base: [0, 0, 0], boomPivotHeightM: 2, maxBoomLengthM: 30,
    maxRadiusM: 25, minRadiusM: 3, maxTipHeightM: 30, boomRadiusM: 1
  };
  const raw = { start_date: '2026-01-05', steps: [step('A')], site_equipment: [{ ...crane, activeFrom: '2026-01-32', activeTo: '2026-02-30' }, { ...crane, id: 'F', activeFrom: '2026-02-30' }] };
  const [until, from] = X.parseScheduleJson(JSON.stringify(raw)).site_equipment;
  assert.deepEqual([until.activeTo, from.activeFrom], ['2026-03-02', '2026-03-02']);
  assert.ok(isEquipmentActiveOnDate({ ...until, activeFrom: undefined }, '2026-01-15'));
  assert.ok(!isEquipmentActiveOnDate(from, '2026-02-10'));
  const { calendar, steps } = X.parseMsProjectXml(
    '<Project><Tasks><Task><UID>0</UID><OutlineLevel>0</OutlineLevel><Notes>[gubim4d-cal:{"mode":"workdays","holidays":["2026-02-30"]}]</Notes></Task>' +
    '<Task><UID>1</UID><Name>t</Name><OutlineLevel>1</OutlineLevel><Start>2026-01-05T08:00:00</Start><Duration>PT80H0M0S</Duration></Task></Tasks></Project>'
  );
  assert.deepEqual([calendar, steps[0].end_date], [{ mode: 'workdays', holidays: ['2026-03-02'] }, '2026-01-17']);
});

test('the days left come back when a shortened task gets its duration back', () => {
  const over = { status_date: '2026-01-11' };
  const s = plan([step('A', { duration_days: 10, actual_start: '2026-01-05', percent_complete: 80, remaining_days: 5 })], over);
  const short = plan([L.rescheduleStep(s.steps[0], '2026-01-05', 2)], over);
  assert.equal(short.steps[0].end_date, '2026-01-13', 'one day is left at least');
  assert.ok(isValidConstructionSchedule(short), 'the session is saved and read again');
  for (const kept of [short, X.parseScheduleJson(X.serializeScheduleJson(short)), X.parseMsProjectXml(X.exportMsProjectXml(short))]) {
    assert.equal(kept.steps[0].end_date, '2026-01-13');
    const back = plan([L.rescheduleStep(kept.steps[0], '2026-01-05', 10)], over).steps[0];
    assert.deepEqual([back.remaining_days, back.end_date], [5, s.steps[0].end_date]);
  }
});

test('the days left go with the progress: at 0 % and in a copy', () => {
  const s = step('A', { actual_start: '2026-01-05', percent_complete: 40, remaining_days: 9 });
  assert.equal(withPercent(s, 0).remaining_days, undefined);
  assert.equal(pasteSteps([s], [s], new Set(), new Set()).steps[1].remaining_days, undefined);
});

test('CSV files of older versions keep the links to ids that end in a quote', () => {
  const row = (id, depends) => `${id},x,2026-01-05,5,${depends}`;
  const read = (cell) => X.parseScheduleCsv(['id,name,start_date,duration_days,depends_on', row('"P12"""', ''), row('"P14"""', ''), row('Z', cell)].join('\n')).steps[2].links;
  assert.deepEqual(read('"P12"";P14"""').map((l) => l.pred_id), ['P12"', 'P14"']);
  assert.deepEqual(read('"P12"":SS;P14"":FF+2"').map((l) => [l.pred_id, l.type, l.lag_days]), [['P12"', 'SS', 0], ['P14"', 'FF', 2]]);
});

console.log(`t203-gantt-audit-test: ${passed} passed`);
