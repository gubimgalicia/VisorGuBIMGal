// G2: Primavera P6 (.xer) import — encoding, tables, WBS, calendar, progress, constraints & warnings.
// Run: node --experimental-strip-types test/t196-xer-import-test.mjs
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

const { decodeXer, parseXer } = await import('../src/domain/schedule4d/exchangeXer.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');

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

/** Builds a minimal valid XER file from table definitions. */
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

// Mon-Fri (P6 days 2..6), 8h/day, holiday on 2026-01-06 (serial 46028 = 1899-12-30 + 46028 days).
const MON_FRI_CAL_DATA =
  '(0||CalendarData()' +
  '(0||DaysOfWeek()' +
  '(0||1() )' +
  '(0||2()(0||0(s|08:00|f|12:00)())(0||1(s|13:00|f|17:00)()))' +
  '(0||3()(0||0(s|08:00|f|12:00)())(0||1(s|13:00|f|17:00)()))' +
  '(0||4()(0||0(s|08:00|f|12:00)())(0||1(s|13:00|f|17:00)()))' +
  '(0||5()(0||0(s|08:00|f|12:00)())(0||1(s|13:00|f|17:00)()))' +
  '(0||6()(0||0(s|08:00|f|12:00)())(0||1(s|13:00|f|17:00)()))' +
  '(0||7() )' +
  ')' +
  '(0||Exceptions()(0||0(d|46028)())))';

const SEVEN_DAY_CAL_DATA =
  '(0||CalendarData()(0||DaysOfWeek()' +
  [1, 2, 3, 4, 5, 6, 7].map((d) => `(0||${d}()(0||0(s|08:00|f|18:00)()))`).join('') +
  '))';

await test('the calendar layout that P6 itself writes: an unnamed level around each list, DEL as line break', () => {
  const nl = '\x7f\x7f  ';
  const shift = `${nl}(0||0(s|08:00|f|12:00)())${nl}(0||1(s|13:00|f|17:00)())`;
  const data =
    `(0||CalendarData()(${nl}(0||DaysOfWeek()(` +
    [1, 2, 3, 4, 5, 6, 7].map((d) => `${nl}(0||${d}()(${d === 1 || d === 2 ? '' : shift}))`).join('') +
    `))${nl}(0||VIEW(ShowTotal|N)())${nl}(0||Exceptions()(` +
    `${nl}(0||0(d|46037)())${nl}(0||1(d|46040)(${shift}))))))`;
  const file = (dataDate) =>
    [
      'ERMHDR\t19.12', '%T\tCALENDAR', '%F\tclndr_id\tdefault_flag\tday_hr_cnt\tclndr_data', `%R\t1\tY\t8\t${data}`,
      '%T\tPROJECT', '%F\tproj_id\tproj_short_name\tclndr_id\tlast_recalc_date', `%R\t9\tP\t1\t${dataDate}`,
      '%T\tTASK', '%F\ttask_id\tproj_id\tclndr_id\ttask_type\ttask_code\ttask_name\ttarget_drtn_hr_cnt\tearly_start_date',
      '%R\t5\t9\t1\tTT_Task\tA\tWork\t8\t2026-01-14 08:00', '%E'
    ].join('\r\n');
  const { schedule } = parseXer(file('2026-01-14 08:00'));
  // Sunday and Monday off. Serial 46037 is 2026-01-15; the other exception is worked.
  assert.deepEqual(schedule.calendar, { mode: 'workdays', workdays: [2, 3, 4, 5, 6], holidays: ['2026-01-15'] });
  assert.equal(schedule.status_date, '2026-01-13');
  assert.equal(parseXer(file('2026-01-14 17:00')).schedule.status_date, '2026-01-14', 'at the end of the day');
});

await test('decodeXer handles UTF-8 (with/without BOM) and Windows-1252 bytes', () => {
  const utf8 = new TextEncoder().encode('Cimentación · Peón · 100 €');
  assert.equal(decodeXer(utf8), 'Cimentación · Peón · 100 €');

  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
  assert.equal(decodeXer(withBom), 'Cimentación · Peón · 100 €');

  // Windows-1252 bytes for "Aña €" (0x41, 0xF1, 0x61, 0x20, 0x80) — invalid UTF-8!
  const win1252 = new Uint8Array([0x41, 0xf1, 0x61, 0x20, 0x80]);
  assert.equal(decodeXer(win1252), 'Aña €');
});

await test('empty XER returns empty schedule with zero warnings', () => {
  const res = parseXer(makeXer([['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date'], [['1', 'Empty', '2026-01-05 08:00']]]]));
  assert.deepEqual(res.projects, [{ id: '1', name: 'Empty' }]);
  assert.equal(res.schedule.steps.length, 0);
  assert.equal(res.schedule.project_name, 'Empty');
  assert.ok(Object.values(res.warnings).every((n) => n === 0));
});

await test('parses WBS hierarchy, working calendar with holiday, typed links, milestones and status_date', () => {
  const xer = makeXer([
    ['CALENDAR', ['clndr_id', 'default_flag', 'clndr_name', 'day_hr_cnt', 'clndr_data'], [
      ['10', 'Y', 'Obra 5d', '8', MON_FRI_CAL_DATA]
    ]],
    ['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date', 'last_recalc_date', 'clndr_id'], [
      ['100', 'P-EMPTY', '2026-01-05 08:00', '', '10'],
      ['200', 'P-MAIN', '2026-01-05 08:00', '2026-01-12 08:00', '10']
    ]],
    ['PROJWBS', ['wbs_id', 'proj_id', 'parent_wbs_id', 'wbs_short_name', 'wbs_name', 'proj_node_flag'], [
      ['1', '200', '', 'ROOT', 'Edificio A', 'Y'],
      ['2', '200', '1', 'EST', 'Torre / Norte', 'N'],
      ['3', '200', '2', 'P1', 'Planta 1', 'N']
    ]],
    ['TASK', [
      'task_id', 'proj_id', 'wbs_id', 'clndr_id', 'task_code', 'task_name', 'task_type', 'status_code',
      'target_drtn_hr_cnt', 'remain_drtn_hr_cnt', 'phys_complete_pct', 'complete_pct_type',
      'early_start_date', 'early_end_date', 'act_start_date', 'act_end_date',
      'cstr_type', 'cstr_date', 'cstr_type2', 'cstr_date2'
    ], [
      // Finished task: 3 working days Mon 5, Wed 7, Thu 8 (Tue 6 is holiday)
      ['1001', '200', '3', '10', 'A10', 'Excavación', 'TT_Task', 'TK_Complete', '24', '0', '100', 'CP_Drtn',
        '2026-01-05 08:00', '2026-01-08 17:00', '2026-01-05 08:00', '2026-01-08 17:00', '', '', '', ''],
      // In-progress task: 4 working days (32h), 16h remaining -> 50%, started Fri 9, remaining starts Data Date Mon 12 -> Mon 12, Tue 13 (end 14)
      ['1002', '200', '3', '10', 'A20', 'Zapatas', 'TT_Task', 'TK_Active', '32', '16', '50', 'CP_Drtn',
        '2026-01-09 08:00', '2026-01-13 17:00', '2026-01-09 08:00', '', '', '', '', ''],
      // Unstarted task with SS +1d lag from A20? No, FS +1d from A20 -> Thu 15 (Wed 14 lag) -> 2 days (Thu 15, Fri 16 -> end 17)
      ['1003', '200', '2', '10', 'A30', 'Pilares', 'TT_Task', 'TK_NotStart', '16', '16', '0', 'CP_Drtn',
        '2026-01-15 08:00', '2026-01-16 17:00', '', '', 'CS_MSOA', '2026-01-15 08:00', 'CS_MEOB', '2026-01-20 17:00'],
      // Milestone linked FS from A30 -> Mon 19 (or Sat 17 since milestone)
      ['1004', '200', '2', '10', 'M10', 'Fin Estructura', 'TT_FinMile', 'TK_NotStart', '0', '0', '0', 'CP_Drtn',
        '', '2026-01-16 17:00', '', '', '', '', '', '']
    ]],
    ['TASKPRED', ['task_pred_id', 'task_id', 'pred_task_id', 'proj_id', 'pred_proj_id', 'pred_type', 'lag_hr_cnt'], [
      ['1', '1002', '1001', '200', '200', 'PR_FS', '0'],
      ['2', '1003', '1002', '200', '200', 'PR_FS', '8'],
      ['3', '1004', '1003', '200', '200', 'PR_FS', '0']
    ]]
  ]);

  const res = parseXer(xer);
  // Selects first project with activities (200), not 100.
  assert.deepEqual(res.projects, [
    { id: '100', name: 'P-EMPTY' },
    { id: '200', name: 'Edificio A' }
  ]);
  assert.equal(res.schedule.project_name, 'Edificio A');
  // Data date 2026-01-12 -> inclusive status_date 2026-01-11.
  assert.equal(res.schedule.status_date, '2026-01-11');
  assert.deepEqual(res.schedule.calendar, {
    mode: 'workdays',
    workdays: [1, 2, 3, 4, 5],
    holidays: ['2026-01-06']
  });

  const [a10, a20, a30, m10] = res.schedule.steps;
  // WBS separator inside name ("Torre / Norte") must be sanitized via wbsPartFromName.
  assert.equal(a10.phase, 'Torre/Norte / Planta 1');
  assert.equal(a30.phase, 'Torre/Norte');
  assert.deepEqual([a10.id, a10.duration_days, a10.actual_start, a10.actual_finish, a10.percent_complete], [
    'A10', 3, '2026-01-05', '2026-01-08', 100
  ]);
  assert.deepEqual([a20.id, a20.duration_days, a20.actual_start, a20.percent_complete, a20.start_date, a20.end_date], [
    'A20', 4, '2026-01-09', 50, '2026-01-09', '2026-01-14'
  ]);
  assert.deepEqual([a30.start_date, a30.end_date, a30.constraint, a30.deadline], [
    '2026-01-15', '2026-01-17', { type: 'SNET', date: '2026-01-15' }, '2026-01-20'
  ]);
  assert.deepEqual(a30.links, [{ pred_id: 'A20', type: 'FS', lag_days: 1 }]);
  assert.equal(m10.duration_days, 0);
  assert.equal(res.warnings.shiftedTasks, 0);
  assert.ok(Object.values(res.warnings).every((n) => n === 0), JSON.stringify(res.warnings));
});

await test('nothing is dropped silently: skipped activities, external links, unsupported constraints, other calendars, shifted tasks', () => {
  const xer = makeXer([
    ['CALENDAR', ['clndr_id', 'default_flag', 'clndr_name', 'day_hr_cnt', 'clndr_data'], [
      ['10', 'Y', '5d 8h', '8', MON_FRI_CAL_DATA],
      ['20', 'N', '7d 10h', '10', SEVEN_DAY_CAL_DATA]
    ]],
    ['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date', 'clndr_id'], [
      ['1', 'Proj1', '2026-01-05 08:00', '10'],
      ['2', 'Proj2', '2026-01-05 08:00', '10']
    ]],
    ['TASK', [
      'task_id', 'proj_id', 'wbs_id', 'clndr_id', 'task_code', 'task_name', 'task_type', 'status_code',
      'target_drtn_hr_cnt', 'early_start_date', 'early_end_date', 'cstr_type', 'cstr_date', 'cstr_type2', 'cstr_date2'
    ], [
      ['10', '1', '', '10', 'A1', 'Base', 'TT_Task', 'TK_NotStart', '16', '2026-01-05 08:00', '2026-01-07 17:00', 'CS_ALAP', '', '', ''],
      // Uses calendar 20 (10h/day -> 20h = 2 days) and has a file start earlier than FS predecessor end -> shifted!
      ['11', '1', '', '20', 'A2', 'OtherCal', 'TT_Task', 'TK_NotStart', '20', '2026-01-05 08:00', '2026-01-07 17:00', 'CS_MSOA', '2026-01-05 08:00', 'CS_MSOB', '2026-01-20 08:00'],
      ['12', '1', '', '10', 'LOE1', 'Management', 'TT_LOE', 'TK_NotStart', '80', '2026-01-05 08:00', '2026-01-20 17:00', '', '', '', ''],
      ['13', '1', '', '10', 'WBS1', 'Summary', 'TT_WBS', 'TK_NotStart', '80', '2026-01-05 08:00', '2026-01-20 17:00', '', '', '', ''],
      ['20', '2', '', '10', 'EXT1', 'External', 'TT_Task', 'TK_NotStart', '8', '2026-01-05 08:00', '2026-01-05 17:00', '', '', '', '']
    ]],
    ['TASKPRED', ['task_pred_id', 'task_id', 'pred_task_id', 'proj_id', 'pred_proj_id', 'pred_type', 'lag_hr_cnt'], [
      ['1', '11', '10', '1', '1', 'PR_FS', '0'],
      // Cross-project external link into Proj1
      ['2', '10', '20', '1', '2', 'PR_FS', '0'],
      // Link to skipped LOE activity (not an external link)
      ['3', '11', '12', '1', '1', 'PR_SS', '0']
    ]]
  ]);

  const res = parseXer(xer, '1');
  assert.deepEqual(res.schedule.steps.map((s) => s.id), ['A1', 'A2']);
  assert.equal(res.schedule.steps[1].duration_days, 2, '20h / 10h per day from task calendar');
  // Task calendar 20 (7d 10h) is now imported into schedule.calendars (G10).
  assert.deepEqual(res.schedule.calendars, [{ id: 'C20', name: '7d 10h', mode: 'calendar' }]);
  assert.equal(res.schedule.steps[1].calendar_id, 'C20');
  assert.deepEqual(res.warnings, {
    unsupportedConstraints: 2, // CS_ALAP on A1 + secondary CS_MSOB on A2
    externalLinks: 1,          // EXT1 (proj 2) -> A1 (proj 1)
    skippedActivities: 2,      // LOE1 + WBS1
    otherCalendars: 0,         // calendar 20 is imported (G10)
    shiftedTasks: 1,           // A2 moved from Jan 5 to Jan 8 after A1
    droppedResources: 0,
    droppedAssignments: 0,
    calendarExceptions: 0,
    droppedCosts: 0
  });

  // Explicitly importing project 2 imports only EXT1 and counts outgoing external link to Proj1.
  const res2 = parseXer(xer, '2');
  assert.deepEqual(res2.schedule.steps.map((s) => s.id), ['EXT1']);
  assert.equal(res2.warnings.externalLinks, 1);
});

await test('says which project it imported, even when two share a name', () => {
  const xer = makeXer([
    ['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date'], [['1', 'Same', '2026-01-05'], ['2', 'Same', '2026-01-05']]],
    ['TASK', ['task_id', 'proj_id', 'task_code', 'task_name', 'task_type', 'target_drtn_hr_cnt'], [['9', '2', 'A', 'Alpha', 'TT_Task', '40']]]
  ]);
  assert.equal(parseXer(xer).projectId, '2');
  assert.equal(parseXer(xer, '1').projectId, '1');
});

await test('dependency cycles in XER resolve safely without infinite loops', () => {
  const xer = makeXer([
    ['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date'], [['1', 'Cycle', '2026-01-05 08:00']]],
    ['TASK', ['task_id', 'proj_id', 'task_code', 'task_name', 'task_type', 'status_code', 'target_drtn_hr_cnt', 'early_start_date', 'early_end_date'], [
      ['1', '1', 'C1', 'Step 1', 'TT_Task', 'TK_NotStart', '16', '2026-01-05 08:00', '2026-01-06 17:00'],
      ['2', '1', 'C2', 'Step 2', 'TT_Task', 'TK_NotStart', '16', '2026-01-07 08:00', '2026-01-08 17:00']
    ]],
    ['TASKPRED', ['task_pred_id', 'task_id', 'pred_task_id', 'pred_type', 'lag_hr_cnt'], [
      ['1', '2', '1', 'PR_FS', '0'],
      ['2', '1', '2', 'PR_SS', '-8']
    ]]
  ]);
  const res = parseXer(xer);
  const resolved = resolveScheduleDates(res.schedule);
  assert.deepEqual(resolved.cyclicStepIds.sort(), ['C1', 'C2']);
  assert.deepEqual(res.schedule.steps[0].links, [{ pred_id: 'C2', type: 'SS', lag_days: -1 }]);
});

await test('durations and lags with a decimal comma are read like those with a point', () => {
  const read = (hours, lag) =>
    parseXer(makeXer([
      ['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date'], [['1', 'P', '2026-01-05 08:00']]],
      ['TASK', ['task_id', 'proj_id', 'task_code', 'task_name', 'task_type', 'target_drtn_hr_cnt', 'early_start_date'], [
        ['1', '1', 'A', 'A', 'TT_Task', hours, '2026-01-05 08:00'],
        ['2', '1', 'B', 'B', 'TT_Task', hours, '2026-01-05 08:00']
      ]],
      ['TASKPRED', ['task_pred_id', 'task_id', 'pred_task_id', 'pred_type', 'lag_hr_cnt'], [['1', '2', '1', 'PR_FS', lag]]]
    ]));
  const comma = read('37,5', '15,5');
  assert.deepEqual([comma.schedule.steps[0].duration_days, comma.schedule.steps[1].lag_days], [5, 2]);
  assert.deepEqual(comma, read('37.5', '15.5'));
});

console.log(`t196-xer-import-test: ${passed} passed`);
