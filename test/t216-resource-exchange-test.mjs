// G10: MS Project XML and Primavera P6 XER import/export of task calendars, resources, assignments, and levelling.
// Run: node --experimental-strip-types test/t216-resource-exchange-test.mjs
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

const {
  exportMsProjectXml,
  exportScheduleCsv,
  parseMsProjectXmlDetailed,
  parseScheduleCsv
} = await import('../src/domain/schedule4d/exchange.ts');
const { parseXer } = await import('../src/domain/schedule4d/exchangeXer.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { demandOf } = await import('../src/domain/schedule4d/resources.ts');
const { resourceLoads } = await import('../src/domain/schedule4d/resourceLoad.ts');
const { applyLeveling, clearLeveling, levelSchedule } = await import('../src/domain/schedule4d/leveling.ts');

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

function makeXer(tables) {
  const lines = ['ERMHDR\t19.12\t2026-01-01\tProject\tadmin\tadmin\tdbxDatabaseNoName\tProject Management\tEUR'];
  for (const [name, fields, rows] of tables) {
    lines.push(`%T\t${name}`);
    lines.push(`%F\t${fields.join('\t')}`);
    for (const row of rows) {
      lines.push(`%R\t${row.join('\t')}`);
    }
  }
  lines.push('%E');
  return lines.join('\r\n') + '\r\n';
}

const step = (id, days, over = {}) => ({
  id,
  name: id,
  phase: 'Fase 1',
  kind: 'construct',
  duration_days: days,
  start_date: '2026-01-05',
  end_date: '2026-01-06',
  depends_on: [],
  lag_days: 0,
  links: [],
  ifc_guids: [],
  ...over
});

await test('MS Project XML round-trip preserves task calendars, resources, availability, assignments, production, and levelling', () => {
  const basePlan = {
    version: '1.0',
    project_name: 'Puente Sur',
    start_date: '2026-01-05',
    calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] },
    calendars: [
      { id: 'SAT', name: 'Hormigonado', mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] },
      { id: 'WE', name: 'Cortes de vía', mode: 'workdays', workdays: [0, 6] },
      { id: 'ALL', name: 'Continuo 24/7', mode: 'calendar' },
      { id: 'UNUSED', name: 'Reserva', mode: 'workdays', workdays: [1, 3, 5] }
    ],
    resources: [
      {
        id: 'CREW1',
        name: 'Encofradores',
        kind: 'crew',
        units: 2,
        availability: [
          { from_date: '2026-01-12', units: 3 },
          { from_date: '2026-02-01', units: 1.5 }
        ]
      },
      { id: 'CRANE1', name: 'Grúa torre', kind: 'machine', units: 1 }
    ],
    steps: [
      step('A', 4, {
        start_date: '2026-01-05',
        calendar_id: 'SAT',
        assignments: [{ resource_id: 'CRANE1', units: 1 }],
        production: { measure: 'volume', rate_per_day: 25, crews: 1.5, crew_id: 'CREW1', quantity: 150 }
      }),
      step('B', 2, {
        start_date: '2026-01-10',
        calendar_id: 'WE',
        assignments: [
          { resource_id: 'CREW1', units: 0.5 },
          { resource_id: 'CRANE1', units: 1 }
        ],
        production: { measure: 'area', rate_per_day: 40, crews: 1, crew_id: 'CREW1', quantity: 80 }
      }),
      step('C', 3, {
        start_date: '2026-01-05',
        calendar_id: 'ALL',
        links: [{ pred_id: 'A', type: 'FS', lag_days: 0 }],
        assignments: [{ resource_id: 'CRANE1', units: 1 }],
        // Levelled without own constraint -> safe SNET written to XML, stripped cleanly on re-import
        leveling: { start_date: '2026-01-15', original_date: '2026-01-09' }
      }),
      step('D', 2, {
        start_date: '2026-01-05',
        constraint: { type: 'SNLT', date: '2026-01-25' },
        assignments: [{ resource_id: 'CREW1', units: 1 }],
        // Levelled WITH an existing constraint -> existing SNLT preserved in XML (not overwritten by SNET)
        leveling: { start_date: '2026-01-14', original_date: '2026-01-05' }
      })
    ]
  };

  const resolvedBefore = resolveScheduleDates(basePlan).schedule;
  const xml = exportMsProjectXml(resolvedBefore);

  // Safe fallback check: no unconfirmed <LevelingDelay>, SNET used on C, SNLT preserved on D.
  assert.doesNotMatch(xml, /<LevelingDelay>/);
  assert.match(xml, /<ConstraintType>4<\/ConstraintType>\s*<ConstraintDate>2026-01-15T08:00:00<\/ConstraintDate>/);
  assert.match(xml, /<ConstraintType>5<\/ConstraintType>\s*<ConstraintDate>2026-01-25T08:00:00<\/ConstraintDate>/);
  assert.match(xml, /<Resources>/);
  assert.match(xml, /<Assignments>/);

  const imported = parseMsProjectXmlDetailed(xml);
  assert.ok(
    Object.values(imported.warnings).flat().every((v) => v === 0),
    `Expected zero warnings on round-trip, got ${JSON.stringify(imported.warnings)}`
  );

  const after = imported.schedule;
  assert.deepEqual(after.calendar, resolvedBefore.calendar);
  assert.deepEqual(after.calendars, resolvedBefore.calendars);
  assert.deepEqual(after.resources, resolvedBefore.resources);

  const byId = new Map(after.steps.map((s) => [s.id, s]));
  for (const prev of resolvedBefore.steps) {
    const cur = byId.get(prev.id);
    assert.ok(cur, `missing step ${prev.id}`);
    assert.equal(cur.start_date, prev.start_date, `start_date mismatch on ${prev.id}`);
    assert.equal(cur.end_date, prev.end_date, `end_date mismatch on ${prev.id}`);
    assert.equal(cur.calendar_id, prev.calendar_id, `calendar_id mismatch on ${prev.id}`);
    assert.deepEqual(cur.constraint, prev.constraint, `constraint mismatch on ${prev.id}`);
    assert.deepEqual(cur.leveling, prev.leveling, `leveling mismatch on ${prev.id}`);
    // Per C7, MS Project XML carries duration and total resource demand, not `production`.
    assert.equal(cur.production, undefined, `production should not travel in MS Project XML (${prev.id})`);
    assert.deepEqual(demandOf(after, cur), demandOf(resolvedBefore, prev), `demandOf mismatch on ${prev.id}`);
  }

  // Clearing levelling after round-trip restores original pre-levelling dates.
  const clearedBefore = resolveScheduleDates(clearLeveling(resolvedBefore)).schedule;
  const clearedAfter = resolveScheduleDates(clearLeveling(after)).schedule;
  assert.deepEqual(
    clearedAfter.steps.map((s) => [s.id, s.start_date, s.end_date]),
    clearedBefore.steps.map((s) => [s.id, s.start_date, s.end_date])
  );
});

await test('MS Project XML import honors edits made in Project to a previously levelled task', () => {
  const basePlan = resolveScheduleDates({
    version: '1.0',
    project_name: 'Edited in MSP',
    start_date: '2026-01-05',
    calendar: { mode: 'calendar' },
    steps: [
      step('A', 4, { start_date: '2026-01-05' }),
      step('C', 3, {
        start_date: '2026-01-09',
        links: [{ pred_id: 'A', type: 'FS', lag_days: 0 }],
        leveling: { start_date: '2026-01-15', original_date: '2026-01-09' }
      })
    ]
  }).schedule;

  const exportedXml = exportMsProjectXml(basePlan);

  // Case 1: User removes the SNET constraint in MS Project and pulls C back to its link start (2026-01-09).
  const pulledEarlierXml = exportedXml
    .replace('<Start>2026-01-15T08:00:00</Start>', '<Start>2026-01-09T08:00:00</Start>')
    .replaceAll('<Finish>2026-01-17T17:00:00</Finish>', '<Finish>2026-01-11T17:00:00</Finish>')
    .replace(
      /<ConstraintType>4<\/ConstraintType>\s*<ConstraintDate>2026-01-15T08:00:00<\/ConstraintDate>/,
      '<ConstraintType>0</ConstraintType>'
    );
  const resEarlier = parseMsProjectXmlDetailed(pulledEarlierXml);
  const cEarlier = resEarlier.schedule.steps.find((s) => s.id === 'C');
  assert.equal(cEarlier.start_date, '2026-01-09');
  assert.equal(cEarlier.leveling, undefined);
  assert.equal(cEarlier.constraint, undefined);
  assert.deepEqual(resEarlier.warnings.movedTasks, []);

  // Case 2: User edits the SNET constraint in MS Project to an earlier date (2026-01-12).
  const editedSnetXml = exportedXml
    .replace('<Start>2026-01-15T08:00:00</Start>', '<Start>2026-01-12T08:00:00</Start>')
    .replaceAll('<Finish>2026-01-17T17:00:00</Finish>', '<Finish>2026-01-14T17:00:00</Finish>')
    .replace('<ConstraintDate>2026-01-15T08:00:00</ConstraintDate>', '<ConstraintDate>2026-01-12T08:00:00</ConstraintDate>');
  const resEdited = parseMsProjectXmlDetailed(editedSnetXml);
  const cEdited = resEdited.schedule.steps.find((s) => s.id === 'C');
  assert.equal(cEdited.start_date, '2026-01-12');
  assert.equal(cEdited.leveling, undefined);
  assert.deepEqual(cEdited.constraint, { type: 'SNET', date: '2026-01-12' });
  assert.deepEqual(resEdited.warnings.movedTasks, []);
});

await test('MS Project external XML import: BaseCalendarUID inheritance, task CalendarUID, Work/Material/Cost resources and Assignments', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <Name>External MSP</Name>
  <StartDate>2026-01-05T08:00:00</StartDate>
  <CalendarUID>1</CalendarUID>
  <MinutesPerDay>480</MinutesPerDay>
  <Calendars>
    <Calendar>
      <UID>1</UID>
      <Name>Standard</Name>
      <IsBaseCalendar>1</IsBaseCalendar>
      <BaseCalendarUID>-1</BaseCalendarUID>
      <WeekDays>
        <WeekDay><DayType>1</DayType><DayWorking>0</DayWorking></WeekDay>
        <WeekDay><DayType>2</DayType><DayWorking>1</DayWorking></WeekDay>
        <WeekDay><DayType>3</DayType><DayWorking>1</DayWorking></WeekDay>
        <WeekDay><DayType>4</DayType><DayWorking>1</DayWorking></WeekDay>
        <WeekDay><DayType>5</DayType><DayWorking>1</DayWorking></WeekDay>
        <WeekDay><DayType>6</DayType><DayWorking>1</DayWorking></WeekDay>
        <WeekDay><DayType>7</DayType><DayWorking>0</DayWorking></WeekDay>
      </WeekDays>
      <Exceptions>
        <Exception>
          <Type>1</Type>
          <DayWorking>0</DayWorking>
          <TimePeriod>
            <FromDate>2026-01-06T00:00:00</FromDate>
            <ToDate>2026-01-06T23:59:00</ToDate>
          </TimePeriod>
        </Exception>
      </Exceptions>
    </Calendar>
    <Calendar>
      <UID>2</UID>
      <Name>Six Days</Name>
      <IsBaseCalendar>1</IsBaseCalendar>
      <BaseCalendarUID>1</BaseCalendarUID>
      <WeekDays>
        <WeekDay><DayType>7</DayType><DayWorking>1</DayWorking></WeekDay>
      </WeekDays>
    </Calendar>
    <Calendar>
      <UID>99</UID>
      <Name>Unused Personal Calendar</Name>
      <IsBaseCalendar>0</IsBaseCalendar>
      <BaseCalendarUID>1</BaseCalendarUID>
    </Calendar>
  </Calendars>
  <Tasks>
    <Task><UID>0</UID><Name>External MSP</Name><OutlineLevel>0</OutlineLevel><Summary>1</Summary></Task>
    <Task>
      <UID>1</UID><Name>Std Task</Name><OutlineLevel>1</OutlineLevel><Summary>0</Summary>
      <Start>2026-01-05T08:00:00</Start><Duration>PT40H0M0S</Duration><DurationFormat>7</DurationFormat>
    </Task>
    <Task>
      <UID>2</UID><Name>Sat Task</Name><OutlineLevel>1</OutlineLevel><Summary>0</Summary>
      <CalendarUID>2</CalendarUID>
      <Start>2026-01-05T08:00:00</Start><Duration>PT40H0M0S</Duration><DurationFormat>7</DurationFormat>
    </Task>
  </Tasks>
  <Resources>
    <Resource><UID>0</UID><Name>Unassigned</Name></Resource>
    <Resource>
      <UID>1</UID><Name>Carpenters</Name><Type>1</Type><MaxUnits>2</MaxUnits>
      <AvailabilityPeriods>
        <AvailabilityPeriod><AvailableFrom>2026-01-12T00:00:00</AvailableFrom><AvailableUnits>3</AvailableUnits></AvailabilityPeriod>
      </AvailabilityPeriods>
    </Resource>
    <Resource><UID>2</UID><Name>Concrete m3</Name><Type>0</Type></Resource>
    <Resource><UID>3</UID><Name>Travel Cost</Name><Type>2</Type></Resource>
    <Resource><UID>4</UID><IsNull>1</IsNull></Resource>
  </Resources>
  <Assignments>
    <Assignment><UID>1</UID><TaskUID>1</TaskUID><ResourceUID>1</ResourceUID><Units>1</Units></Assignment>
    <Assignment><UID>2</UID><TaskUID>1</TaskUID><ResourceUID>1</ResourceUID><Units>0.5</Units></Assignment>
    <Assignment><UID>3</UID><TaskUID>2</TaskUID><ResourceUID>1</ResourceUID><Units>1</Units></Assignment>
    <Assignment><UID>4</UID><TaskUID>1</TaskUID><ResourceUID>2</ResourceUID><Units>50</Units></Assignment>
    <Assignment><UID>5</UID><TaskUID>1</TaskUID><ResourceUID>0</ResourceUID><Units>1</Units></Assignment>
  </Assignments>
</Project>`;

  const { schedule, warnings } = parseMsProjectXmlDetailed(xml);
  // Material (UID 2) and Cost (UID 3) are dropped; Work (UID 1) is imported; UID 0 & IsNull ignored.
  assert.equal(warnings.droppedResources, 2);
  assert.equal(warnings.droppedCosts, 0);
  assert.deepEqual(warnings.movedTasks, []);

  // Only used non-project calendar (UID 2) is imported, inheriting holiday 2026-01-06 from UID 1!
  assert.deepEqual(schedule.calendars, [
    { id: 'C2', name: 'Six Days', mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6], holidays: ['2026-01-06'] }
  ]);
  assert.deepEqual(schedule.resources, [
    { id: 'R1', name: 'Carpenters', kind: 'crew', units: 2, availability: [{ from_date: '2026-01-12', units: 3 }] }
  ]);

  const [t1, t2] = schedule.steps;
  // T1 (Mon-Fri with holiday Tue 6): 5 workdays -> Mon 5, Wed 7, Thu 8, Fri 9, Mon 12 (end 2026-01-13)
  assert.deepEqual([t1.calendar_id, t1.start_date, t1.end_date], [undefined, '2026-01-05', '2026-01-13']);
  // T2 (Mon-Sat with inherited holiday Tue 6): 5 workdays -> Mon 5, Wed 7, Thu 8, Fri 9, Sat 10 (end 2026-01-11)
  assert.deepEqual([t2.calendar_id, t2.start_date, t2.end_date], ['C2', '2026-01-05', '2026-01-11']);
  // Duplicate assignments for R1 on T1 summed (1 + 0.5 = 1.5); dropped Material & UID 0 ignored.
  assert.deepEqual(t1.assignments, [{ resource_id: 'R1', units: 1.5 }]);
  assert.deepEqual(t2.assignments, [{ resource_id: 'R1', units: 1 }]);

  // Feeds straight into resourceLoads and levelSchedule!
  const loads = resourceLoads(resolveScheduleDates(schedule));
  assert.equal(loads[0].peak, 2.5);
  assert.equal(loads[0].overloadedDays, 4); // Mon 5, Wed 7, Thu 8, Fri 9
  const proposal = levelSchedule(schedule, { withinFloat: false });
  assert.equal(proposal.unresolved.length, 0);
  assert.equal(proposal.moves.length, 1);
  const applied = resolveScheduleDates(applyLeveling(schedule, proposal));
  assert.equal(resourceLoads(applied)[0].overloadedDays, 0);
});

await test('P6 XER import: task calendars, RSRC, RSRCRATE availability, TASKRSRC daily units, and safe droppedResources', () => {
  const MON_FRI_8H =
    '(0||CalendarData()(0||DaysOfWeek()' +
    '(0||1())' +
    [2, 3, 4, 5, 6].map((d) => `(0||${d}()(0||0(s|08:00|f|16:00)()))`).join('') +
    '(0||7())))';
  const MON_SAT_10H =
    '(0||CalendarData()(0||DaysOfWeek()' +
    '(0||1())' +
    [2, 3, 4, 5, 6, 7].map((d) => `(0||${d}()(0||0(s|07:00|f|17:00)()))`).join('') +
    '))';

  const xer = makeXer([
    ['CALENDAR', ['clndr_id', 'default_flag', 'clndr_name', 'day_hr_cnt', 'clndr_data'], [
      ['10', 'Y', 'Obra 5d 8h', '8', MON_FRI_8H],
      ['20', 'N', 'Hormigonado 6d 10h', '10', MON_SAT_10H]
    ]],
    ['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date', 'clndr_id'], [
      ['1', 'P1', '2026-01-05 08:00', '10'],
      ['2', 'P2', '2026-01-05 08:00', '10']
    ]],
    ['RSRC', ['rsrc_id', 'rsrc_short_name', 'rsrc_name', 'rsrc_type', 'clndr_id', 'def_qty_per_hr'], [
      ['101', 'ENC', 'Encofradores', 'RT_Labor', '10', '1'],
      ['102', 'GRU', 'Grúa móvil', 'RT_Equip', '10', '1'],
      ['103', 'HOR', 'Hormigón HA-25', 'RT_Mat', '10', '10'],
      ['104', 'UNK', 'Desconocido', 'RT_CustomType', '10', '1']
    ]],
    ['RSRCRATE', ['rsrc_rate_id', 'rsrc_id', 'start_date', 'max_qty_per_hr'], [
      ['1', '101', '2026-01-01 00:00', '2'],
      ['2', '101', '2026-01-12 00:00', '3'],
      ['3', '102', '2026-01-01 00:00', '1']
    ]],
    ['TASK', ['task_id', 'proj_id', 'clndr_id', 'task_code', 'task_name', 'task_type', 'target_drtn_hr_cnt', 'early_start_date'], [
      // 8h/d task: 24h = 3 days
      ['1', '1', '10', 'A1', 'Cimentación', 'TT_Task', '24', '2026-01-05 08:00'],
      // 10h/d task on calendar 20: 60h = 6 days (Mon 5..Sat 10 -> end Sun 11)
      ['2', '1', '20', 'A2', 'Alzado', 'TT_Task', '60', '2026-01-05 07:00'],
      // Task referencing a calendar id missing from CALENDAR table -> counted in otherCalendars
      ['3', '1', '999', 'A3', 'MissingCal', 'TT_Task', '8', '2026-01-05 08:00'],
      // Other project task
      ['4', '2', '10', 'B1', 'OtherProj', 'TT_Task', '8', '2026-01-05 08:00']
    ]],
    ['TASKRSRC', ['taskrsrc_id', 'task_id', 'rsrc_id', 'role_id', 'target_qty_per_hr', 'target_qty'], [
      // A1 (8h/d) uses ENC (8h/d) at 1,5/hr (comma decimal!) -> 1.5 units
      ['1', '1', '101', '', '1,5', '36'],
      // A1 uses GRU via target_qty fallback only (24h over 3d on 8h/d resource -> 1 unit)
      ['2', '1', '102', '', '', '24'],
      // A2 (10h/d) uses 1 full crew ENC (1/hr) -> 1 unit (NOT 1.25; avoids false overload on 10h calendars)
      ['3', '2', '101', '', '1', '60'],
      // A2 uses 1 full machine GRU via target_qty fallback only (60h over 6d on 10h/d task -> 1 unit)
      ['8', '2', '102', '', '', '60'],
      // Material & unknown resource assignments ignored (resources already counted in droppedResources)
      ['4', '2', '103', '', '5', '300'],
      ['5', '2', '104', '', '1', '60'],
      // Role-only assignment counted in droppedResources
      ['6', '3', '', '55', '1', '8'],
      // Assignment on other project's task does not leak into P1
      ['7', '4', '101', '', '2', '16']
    ]]
  ]);

  const res = parseXer(xer, '1');
  assert.deepEqual(res.warnings, {
    unsupportedConstraints: 0,
    externalLinks: 0,
    skippedActivities: 0,
    otherCalendars: 1,     // missing calendar 999
    shiftedTasks: 0,
    droppedResources: 3,   // RT_Mat (103), unknown RT_CustomType (104), role 55
    droppedAssignments: 0,
    calendarExceptions: 0,
    droppedCosts: 0
  });

  assert.deepEqual(res.schedule.calendars, [
    { id: 'C20', name: 'Hormigonado 6d 10h', mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] }
  ]);
  assert.deepEqual(res.schedule.resources, [
    { id: 'ENC', name: 'Encofradores', kind: 'crew', units: 2, availability: [{ from_date: '2026-01-12', units: 3 }] },
    { id: 'GRU', name: 'Grúa móvil', kind: 'machine', units: 1 }
  ]);

  const byId = new Map(res.schedule.steps.map((s) => [s.id, s]));
  assert.equal(byId.get('A1').calendar_id, undefined);
  assert.equal(byId.get('A2').calendar_id, 'C20');
  assert.equal(byId.get('A2').end_date, '2026-01-11', '6 workdays on Mon-Sat ends Sun Jan 11');
  assert.equal(byId.get('A3').calendar_id, undefined);
  assert.deepEqual(byId.get('A1').assignments, [
    { resource_id: 'ENC', units: 1.5 },
    { resource_id: 'GRU', units: 1 }
  ]);
  assert.deepEqual(byId.get('A2').assignments, [
    { resource_id: 'ENC', units: 1 },
    { resource_id: 'GRU', units: 1 }
  ]);
  assert.equal(byId.get('A3').assignments, undefined);

  // Feeds cleanly into resourceLoads (A1 1.5 + A2 1 = 2.5 > 2 on Mon-Wed Jan 5..7; A2 alone on Thu-Sat is 1/2, no false overload).
  const loads = resourceLoads(resolveScheduleDates(res.schedule));
  const encLoad = loads.find((l) => l.resourceId === 'ENC');
  assert.equal(encLoad.peak, 2.5);
  assert.equal(encLoad.overloadedDays, 3);
  const gruLoad = loads.find((l) => l.resourceId === 'GRU');
  // GRU has capacity 1: A1 (Mon-Wed) + A2 (Mon-Sat) -> 2/1 on Mon-Wed (3 days), 1/1 on Thu-Sat (no false overload!).
  assert.equal(gruLoad.peak, 2);
  assert.equal(gruLoad.overloadedDays, 3);
});

await test('P6 XER import: one full crew on a 10h task against a 1-crew resource produces no false overload', () => {
  const MON_FRI_8H =
    '(0||CalendarData()(0||DaysOfWeek()(0||1())' +
    [2, 3, 4, 5, 6].map((d) => `(0||${d}()(0||0(s|08:00|f|16:00)()))`).join('') +
    '(0||7())))';
  const MON_FRI_10H =
    '(0||CalendarData()(0||DaysOfWeek()(0||1())' +
    [2, 3, 4, 5, 6].map((d) => `(0||${d}()(0||0(s|07:00|f|17:00)()))`).join('') +
    '(0||7())))';

  const xer = makeXer([
    ['CALENDAR', ['clndr_id', 'default_flag', 'clndr_name', 'day_hr_cnt', 'clndr_data'], [
      ['10', 'Y', '8h', '8', MON_FRI_8H],
      ['20', 'N', '10h', '10', MON_FRI_10H]
    ]],
    ['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date', 'clndr_id'], [['1', 'P', '2026-01-05 08:00', '10']]],
    ['RSRC', ['rsrc_id', 'rsrc_short_name', 'rsrc_name', 'rsrc_type', 'clndr_id', 'def_qty_per_hr'], [
      ['1', 'C1', 'Crew 1', 'RT_Labor', '10', '1']
    ]],
    ['TASK', ['task_id', 'proj_id', 'clndr_id', 'task_code', 'task_name', 'task_type', 'target_drtn_hr_cnt', 'early_start_date'], [
      ['1', '1', '20', 'T1', 'Long shift', 'TT_Task', '50', '2026-01-05 07:00']
    ]],
    ['TASKRSRC', ['taskrsrc_id', 'task_id', 'rsrc_id', 'target_qty_per_hr', 'target_qty'], [
      ['1', '1', '1', '1', '50']
    ]]
  ]);
  const res = parseXer(xer);
  assert.deepEqual(res.schedule.steps[0].assignments, [{ resource_id: 'C1', units: 1 }]);
  const [load] = resourceLoads(resolveScheduleDates(res.schedule));
  assert.equal(load.peak, 1);
  assert.equal(load.overloadedDays, 0);
});

await test('CSV export/import remains unchanged (carries no resources or task calendars)', () => {
  const schedule = {
    version: '1.0',
    project_name: 'CSV Check',
    start_date: '2026-01-05',
    calendars: [{ id: 'SAT', name: 'Sat', mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] }],
    resources: [{ id: 'R1', name: 'Crew', kind: 'crew', units: 2 }],
    steps: [step('A', 3, { calendar_id: 'SAT', assignments: [{ resource_id: 'R1', units: 1 }] })]
  };
  const csv = exportScheduleCsv(schedule);
  assert.doesNotMatch(csv, /calendar_id|assignments|resources/);
  const parsed = parseScheduleCsv(csv);
  assert.equal(parsed.steps.length, 1);
  assert.equal(parsed.resources, undefined);
  assert.equal(parsed.calendars, undefined);
});

if (process.exitCode) console.error('t216 FAILED');
else console.log(`t216 PASSED (${passed})`);
