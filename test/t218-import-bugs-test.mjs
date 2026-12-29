// Regression tests of the import bugs found in the planner bug hunt (docs/19): P6 and MS Project calendars, resources and assignments.
// Run: node --experimental-strip-types test/t218-import-bugs-test.mjs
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

const { parseXer } = await import('../src/domain/schedule4d/exchangeXer.ts');
const { exportMsProjectXml, parseMsProjectXmlDetailed } = await import('../src/domain/schedule4d/exchange.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');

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

// --- P6 ---------------------------------------------------------------------

/** `{ TABLE: [{ column: value }] }` as an XER file. */
const xerOf = (tables) =>
  ['ERMHDR\t19.12', ...Object.entries(tables).flatMap(([name, rows]) => {
    const fields = [...new Set(rows.flatMap(Object.keys))];
    return [`%T\t${name}`, `%F\t${fields.join('\t')}`, ...rows.map((r) => `%R\t${fields.map((f) => r[f] ?? '').join('\t')}`)];
  }), '%E'].join('\r\n');
const shift = '(0||0(s|08:00|f|17:00)())';
const serial = (iso) => Date.parse(iso) / 86_400_000 + 25569;
const week = (days) => `(0||DaysOfWeek()(${[1, 2, 3, 4, 5, 6, 7].map((d) => `(0||${d}()(${days.includes(d) ? shift : ''}))`).join('')}))`;
const exceptions = (...list) => `(0||Exceptions()(${list.map(([iso, works], i) => `(0||${i}(d|${serial(iso)})(${works ? shift : ''}))`).join('')}))`;
const clndr = (...parts) => `(0||CalendarData()(${parts.join('')}))`;
const MON_FRI = week([2, 3, 4, 5, 6]);
const p6 = (over) => parseXer(xerOf({ PROJECT: [{ proj_id: '1', proj_short_name: 'P', plan_start_date: '2026-01-05 08:00', clndr_id: '1' }], ...over }), '1');
const activity = (over = {}) => ({
  task_id: '1', proj_id: '1', clndr_id: '1', task_code: 'A', task_name: 'A', task_type: 'TT_Task', target_drtn_hr_cnt: '40', early_start_date: '2026-01-05 08:00', ...over
});
const plainCalendar = { clndr_id: '1', default_flag: 'Y', clndr_name: 'Base', day_hr_cnt: '8', clndr_data: clndr(MON_FRI) };

test('G-01 a P6 calendar takes the seven days and the hours of its base', () => {
  const { schedule, warnings } = p6({
    CALENDAR: [
      { clndr_id: '1', default_flag: 'Y', clndr_name: 'Seven', day_hr_cnt: '10', clndr_data: clndr(week([1, 2, 3, 4, 5, 6, 7])) },
      { clndr_id: '2', clndr_name: 'Child', base_clndr_id: '1', clndr_data: clndr(exceptions(['2026-01-06', false])) }
    ],
    TASK: [activity({ clndr_id: '2', target_drtn_hr_cnt: '70', early_end_date: '2026-01-12 18:00' })]
  });
  assert.deepEqual([schedule.calendars[0].workdays, schedule.calendars[0].holidays], [[0, 1, 2, 3, 4, 5, 6], ['2026-01-06']]);
  assert.deepEqual([schedule.steps[0].duration_days, schedule.steps[0].end_date, warnings.shiftedTasks], [7, '2026-01-13', 0]);
});

test('G-02 a day worked in a P6 calendar undoes the holiday of its base', () => {
  const { schedule, warnings } = p6({
    CALENDAR: [
      { ...plainCalendar, clndr_data: clndr(MON_FRI, exceptions(['2026-01-06', false], ['2026-01-07', false])) },
      { clndr_id: '2', clndr_name: 'Child', base_clndr_id: '1', day_hr_cnt: '8', clndr_data: clndr(exceptions(['2026-01-06', true])) }
    ],
    TASK: [activity({ clndr_id: '2', early_end_date: '2026-01-12 17:00' })]
  });
  assert.deepEqual(schedule.calendars[0].holidays, ['2026-01-07']);
  assert.deepEqual([schedule.steps[0].end_date, warnings.shiftedTasks, warnings.calendarExceptions], ['2026-01-13', 0, 0]);
});

test('C-07 a Saturday worked in P6 is counted, and the task that finishes later too', () => {
  const read = (...saturdays) => p6({
    CALENDAR: [{ ...plainCalendar, clndr_data: clndr(MON_FRI, exceptions(...saturdays.map((d) => [d, true]))) }],
    TASK: [activity({ target_drtn_hr_cnt: '48', early_end_date: saturdays[0] === '2026-01-10' ? '2026-01-10 17:00' : '2026-01-12 17:00' })]
  }).warnings;
  assert.deepEqual([read('2026-01-10').calendarExceptions, read('2026-01-10').shiftedTasks], [1, 1]);
  // One far from the project changes nothing.
  assert.deepEqual([read('2020-01-11').calendarExceptions, read('2020-01-11').shiftedTasks], [0, 0]);
});

test('C-07 a finish that differs only by part of a day is not reported', () => {
  const read = (over) => p6({ CALENDAR: [plainCalendar], TASK: [activity(over)] }).warnings.shiftedTasks;
  assert.equal(read({ target_drtn_hr_cnt: '12', early_end_date: '2026-01-06 12:00' }), 0);
  // Five whole days from noon end on the sixth day.
  assert.equal(read({ early_start_date: '2026-01-05 13:00', early_end_date: '2026-01-12 12:00' }), 0);
  assert.equal(read({ early_end_date: '2026-01-14 17:00' }), 1);
});

const labor = (rsrc_id, name, over = {}) => ({ rsrc_id, rsrc_short_name: name, rsrc_name: name, rsrc_type: 'RT_Labor', def_qty_per_hr: '1', ...over });

test('C-09 G-18 resources that only another P6 project uses stay out, and are not counted', () => {
  const { schedule, warnings } = p6({
    CALENDAR: [plainCalendar],
    RSRC: [labor('1', 'Mine'), labor('2', 'Other'), labor('3', 'Cement', { rsrc_type: 'RT_Mat' }), labor('4', 'Idle')],
    TASK: [activity(), activity({ task_id: '2', proj_id: '2', task_code: 'B' })],
    TASKRSRC: [
      { task_id: '1', rsrc_id: '1', target_qty_per_hr: '1' }, { task_id: '2', rsrc_id: '2', target_qty_per_hr: '1' },
      { task_id: '2', rsrc_id: '3', target_qty_per_hr: '1' }, { task_id: '2', role_id: '9', target_qty_per_hr: '1' }
    ]
  });
  // Nobody uses `Idle`, so no other project claims it.
  assert.deepEqual(schedule.resources.map((r) => r.id), ['Mine', 'Idle']);
  assert.deepEqual([warnings.droppedResources, warnings.droppedAssignments], [0, 0]);
});

test('C-10 a P6 assignment with a rate of 0 takes its units from the total', () => {
  const read = (assignment, task = {}) => {
    const { schedule, warnings } = p6({
      CALENDAR: [plainCalendar], RSRC: [labor('1', 'Crew')], TASK: [activity({ target_drtn_hr_cnt: '56', ...task })],
      TASKRSRC: [{ task_id: '1', rsrc_id: '1', ...assignment }]
    });
    return [schedule.steps[0].assignments?.[0].units, warnings.droppedAssignments];
  };
  assert.deepEqual(read({ target_qty: '56', target_qty_per_hr: '0' }), [1, 0]);
  assert.deepEqual(read({ target_qty: '0', target_qty_per_hr: '0' }), [undefined, 0], 'it asks for nothing');
  assert.deepEqual(read({ target_qty: '8', target_qty_per_hr: '0' }, { task_type: 'TT_Mile' }), [undefined, 1]);
});

test('C-11 G-05 a P6 rate applies from its date', () => {
  const read = (rates, def = '1') => {
    const [{ units, availability }] = p6({
      CALENDAR: [plainCalendar], RSRC: [labor('1', 'Crew', { def_qty_per_hr: def })], TASK: [activity()],
      RSRCRATE: rates.map(([start_date, max_qty_per_hr]) => ({ rsrc_id: '1', start_date, max_qty_per_hr }))
    }).schedule.resources;
    return [units, availability];
  };
  assert.deepEqual(read([['2026-02-01 08:00', '3']]), [1, [{ from_date: '2026-02-01', units: 3 }]]);
  assert.deepEqual(read([['2026-01-05 00:00', '3'], ['2026-02-01 00:00', '4']]), [3, [{ from_date: '2026-02-01', units: 4 }]]);
  assert.deepEqual(read([['2026-02-01 08:00', '3']], ''), [3, undefined], 'without a default nothing else is known');
});

// --- MS Project -------------------------------------------------------------

const WEEK = [1, 2, 3, 4, 5, 6, 7].map((d) => `<WeekDay><DayType>${d}</DayType><DayWorking>${d > 1 && d < 7 ? 1 : 0}</DayWorking></WeekDay>`).join('');
const msp = ({ exceptions: exc = '', tasks, resources = '', assignments = '' }) =>
  parseMsProjectXmlDetailed(`<?xml version="1.0"?><Project xmlns="http://schemas.microsoft.com/project"><Name>P</Name><StartDate>2026-03-02T08:00:00</StartDate><CalendarUID>1</CalendarUID>
<Calendars><Calendar><UID>1</UID><Name>Std</Name><IsBaseCalendar>1</IsBaseCalendar><WeekDays>${WEEK}</WeekDays><Exceptions>${exc}</Exceptions></Calendar></Calendars>
<Tasks>${tasks}</Tasks><Resources>${resources}</Resources><Assignments>${assignments}</Assignments></Project>`);
const mspTask = (uid, days, finish, more = '') =>
  `<Task><UID>${uid}</UID><Name>T${uid}</Name><OutlineLevel>1</OutlineLevel><Start>2026-03-02T08:00:00</Start><Finish>${finish}T17:00:00</Finish><Duration>PT${days * 8}H0M0S</Duration>${more}</Task>`;
const exception = (from, to, over) => {
  const tags = { Type: 1, DayWorking: 0, ...over };
  return `<Exception><TimePeriod><FromDate>${from}T00:00:00</FromDate><ToDate>${to}T23:59:00</ToDate></TimePeriod>${Object.entries(tags).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</Exception>`;
};

test('C-07 a Saturday worked in MS Project is counted, and the task that finishes later is named', () => {
  const { schedule, warnings } = msp({ exceptions: exception('2026-03-07', '2026-03-07', { DayWorking: 1 }), tasks: mspTask(1, 10, '2026-03-12') });
  assert.equal(schedule.steps[0].end_date, '2026-03-14');
  assert.deepEqual([warnings.movedTasks, warnings.calendarExceptions], [['T1'], 1]);
  // Working hours changed on a day that is worked anyway lose nothing.
  const hours = msp({ exceptions: exception('2026-03-04', '2026-03-04', { DayWorking: 1 }), tasks: mspTask(1, 10, '2026-03-13') }).warnings;
  assert.deepEqual([hours.movedTasks, hours.calendarExceptions], [[], 0]);
});

test('C-07 yearly and weekly holidays of MS Project become dates', () => {
  const holidays = (from, to, over) => {
    const { schedule, warnings } = msp({ exceptions: exception(from, to, over), tasks: mspTask(1, 5, '2026-03-06') });
    return [schedule.calendar.holidays ?? [], warnings.calendarExceptions];
  };
  const yearly = { Type: 2, Month: 0, MonthDay: 1 };
  assert.deepEqual(holidays('2026-01-01', '2028-12-31', yearly), [['2026-01-01', '2027-01-01', '2028-01-01'], 0]);
  assert.deepEqual(holidays('2026-01-01', '2040-12-31', { ...yearly, EnteredByOccurrences: 1, Occurrences: 2 }), [['2026-01-01', '2027-01-01'], 0]);
  // The fourth Thursday and the last Monday of a month, as in Microsoft's reference.
  assert.deepEqual(holidays('2026-01-01', '2027-12-31', { Type: 3, Month: 10, MonthItem: 7, MonthPosition: 3 }), [['2026-11-26', '2027-11-25'], 0]);
  assert.deepEqual(holidays('2026-01-01', '2026-12-31', { Type: 3, Month: 4, MonthItem: 4, MonthPosition: 4 }), [['2026-05-25'], 0]);
  // Tuesdays and Thursdays (4 + 16), every two weeks.
  assert.deepEqual(holidays('2026-03-02', '2026-03-20', { Type: 6, DaysOfWeek: 20, Period: 2 }), [['2026-03-03', '2026-03-05', '2026-03-17', '2026-03-19'], 0]);
  assert.deepEqual(holidays('2026-03-02', '2026-03-08', { Type: 1, Period: 3 }), [['2026-03-02', '2026-03-05', '2026-03-08'], 0]);
  // A kind that is not known is left out, and said when it touches the project.
  assert.deepEqual(holidays('2026-03-01', '2026-12-31', { Type: 5, MonthItem: 4, MonthPosition: 0 }), [[], 1]);
  assert.deepEqual(holidays('2020-03-01', '2020-12-31', { Type: 5, MonthItem: 4, MonthPosition: 0 }), [[], 0]);
});

const resource = (periods, max = 2) =>
  `<Resource><UID>1</UID><Name>Crew</Name><Type>1</Type><MaxUnits>${max}</MaxUnits><AvailabilityPeriods>${periods
    .map(([from, to, units]) => `<AvailabilityPeriod>${from ? `<AvailableFrom>${from}T00:00:00</AvailableFrom>` : ''}${to ? `<AvailableTo>${to}</AvailableTo>` : ''}<AvailableUnits>${units}</AvailableUnits></AvailabilityPeriod>`)
    .join('')}</AvailabilityPeriods></Resource>`;

test('C-06 G-12 an availability period of MS Project ends', () => {
  const read = (...periods) => {
    const [{ units, availability }] = msp({ resources: resource(periods), tasks: mspTask(1, 5, '2026-03-06') }).schedule.resources;
    return [units, availability?.map((a) => `${a.from_date} ${a.units}`)];
  };
  assert.deepEqual(read(['2026-03-02', '2026-03-31T23:59:00', 2]), [2, ['2026-03-02 2', '2026-04-01 0']]);
  assert.deepEqual(read(['2026-03-02', '2026-03-31T23:59:00', 2], ['2026-04-01', '', 3]), [2, ['2026-03-02 2', '2026-04-01 3']]);
  assert.deepEqual(read(['2026-03-02', '2026-03-31T23:59:00', 2], ['2026-05-01', '', 3]), [2, ['2026-03-02 2', '2026-04-01 0', '2026-05-01 3']]);
  // The dates MS Project writes for "no limit".
  assert.deepEqual(read(['1984-01-01', '2026-03-31T23:59:00', 5], ['2026-04-01', '2049-12-31T23:59:00', 3]), [5, ['2026-04-01 3']]);
  assert.deepEqual(read(['', '2026-03-31T23:59:00', 5]), [5, ['2026-04-01 0']]);
});

test('C-05 availability changed in MS Project wins over the note of our own export', () => {
  const plan = resolveScheduleDates({
    version: '1.0', project_name: 'x', start_date: '2026-03-02',
    resources: [{ id: 'CR', name: 'Crew', kind: 'machine', units: 3, availability: [{ from_date: '2026-04-01', units: 1 }] }],
    steps: [{ id: 'A', name: 'A', phase: 'P', kind: 'construct', duration_days: 5, start_date: '2026-03-02', end_date: '2026-03-07', depends_on: [], lag_days: 0, ifc_guids: [] }]
  }).schedule;
  const xml = exportMsProjectXml(plan);
  assert.deepEqual(parseMsProjectXmlDetailed(xml).schedule.resources, plan.resources);
  const block = /<AvailabilityPeriods>[\s\S]*<\/AvailabilityPeriods>/;
  assert.match(xml, block);
  const edited = xml.replace(block, '<AvailabilityPeriods><AvailabilityPeriod><AvailableFrom>2026-05-01T00:00:00</AvailableFrom><AvailableUnits>5</AvailableUnits></AvailabilityPeriod></AvailabilityPeriods>');
  assert.deepEqual(parseMsProjectXmlDetailed(edited).schedule.resources, [{ ...plan.resources[0], availability: [{ from_date: '2026-05-01', units: 5 }] }]);
  const removed = parseMsProjectXmlDetailed(xml.replace(block, '')).schedule.resources[0];
  assert.deepEqual([removed.id, removed.kind, removed.availability], ['CR', 'machine', undefined]);
});

test('C-10 an assignment on a summary task of MS Project is counted', () => {
  const summary = '<Task><UID>1</UID><Name>Floor</Name><OutlineLevel>1</OutlineLevel><Summary>1</Summary></Task>';
  const inside = mspTask(2, 5, '2026-03-06').replace('<OutlineLevel>1', '<OutlineLevel>2');
  const assign = (task) => `<Assignment><TaskUID>${task}</TaskUID><ResourceUID>1</ResourceUID><Units>1</Units></Assignment>`;
  const { schedule, warnings } = msp({ resources: resource([]), tasks: summary + inside, assignments: assign(1) + assign(2) });
  assert.deepEqual(schedule.steps[0].assignments, [{ resource_id: 'R1', units: 1 }]);
  assert.equal(warnings.droppedAssignments, 1);
});

console.log(`t218-import-bugs-test: ${passed} passed`);
