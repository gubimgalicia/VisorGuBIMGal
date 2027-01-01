// Unit tests for Track A (4D Gantt Engine): working-day calendar + holidays,
// typed FS/SS/FF/SF links with per-link lag, CPM critical path & float (calendar + workdays),
// As-Built / Task Colors visual snapshots, findUnlinkedElements, MS Project XML / CSV / JSON
// round-trips with typed links & calendar, and schedule4dStore undo/redo & presets.
// Run: node --experimental-strip-types test/t190-gantt-cpm-calendar-test.mjs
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
  addScheduleDays,
  addWorkDuration,
  diffScheduleDays,
  enumerateNonWorkingRanges,
  isWorkingDay,
  snapToWorkingDay,
  subtractWorkDuration
} = await import('../src/domain/schedule4d/calendar.ts');
const {
  build4dVisualSnapshot,
  constraintStart,
  findUnlinkedElements,
  linkCandidateStart,
  resolveScheduleDates
} = await import('../src/domain/schedule4d/schedule.ts');
const {
  exportMsProjectXml,
  exportScheduleCsv,
  parseMsProjectXmlDetailed,
  parseScheduleCsv,
  parseScheduleJson,
  serializeScheduleJson
} = await import('../src/domain/schedule4d/exchange.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const {
  createMemorySessionBackend,
  createSessionPersistence
} = await import('../src/infrastructure/storage/sessionDb.ts');
const { startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createWorkspaceStore } = await import('../src/ui/stores/workspaceStore.ts');
const { hexToPackedRgba } = await import('../src/domain/selection/selectionSets.ts');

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

function makeStep(id, overrides = {}) {
  return {
    id,
    name: `Task ${id}`,
    phase: 'Phase 1',
    kind: 'construct',
    duration_days: 5,
    start_date: '2026-03-02',
    end_date: '2026-03-07',
    depends_on: [],
    lag_days: 0,
    ifc_guids: [],
    ...overrides
  };
}

await test('WorkCalendar skips weekends and holidays with exact forward/backward duration symmetry', () => {
  // 2026-03-02 is Monday; 2026-03-07/08 is Sat/Sun; add Wed 2026-03-04 as a holiday.
  const cal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-03-04'] };

  assert.equal(isWorkingDay('2026-03-02', cal), true); // Mon
  assert.equal(isWorkingDay('2026-03-04', cal), false); // Holiday Wed
  assert.equal(isWorkingDay('2026-03-07', cal), false); // Sat
  assert.equal(snapToWorkingDay('2026-03-07', cal, 'forward'), '2026-03-09');
  assert.equal(snapToWorkingDay('2026-03-07', cal, 'backward'), '2026-03-06');

  // 5 working days from Mon Mar 2 skipping Wed Mar 4 + Sat/Sun = Mon 2, Tue 3, Thu 5, Fri 6, Mon 9 -> exclusive Tue Mar 10
  const end5 = addWorkDuration('2026-03-02', 5, cal);
  assert.equal(end5, '2026-03-10');
  assert.equal(diffScheduleDays('2026-03-02', end5, cal), 5);
  assert.equal(subtractWorkDuration(end5, 5, cal), '2026-03-02');

  // Milestone (0 days) preserves date
  assert.equal(addWorkDuration('2026-03-02', 0, cal), '2026-03-02');
  assert.equal(subtractWorkDuration('2026-03-02', 0, cal), '2026-03-02');

  // Lag shifting skips non-working days
  assert.equal(addScheduleDays('2026-03-06', 2, cal), '2026-03-10'); // Fri 6 + Mon 9 -> Tue 10
  assert.equal(addScheduleDays('2026-03-10', -2, cal), '2026-03-06'); // Mon 9, Fri 6 -> Fri 6

  // Non-working spans enumeration for timeline shading
  const spans = enumerateNonWorkingRanges('2026-03-02', '2026-03-10', cal);
  assert.deepEqual(spans, [
    { startDate: '2026-03-04', endDate: '2026-03-05', days: 1, isHoliday: true },
    { startDate: '2026-03-07', endDate: '2026-03-09', days: 2, isHoliday: false }
  ]);
});

await test('resolveScheduleDates handles FS, SS, FF, SF dependencies with per-link lags', () => {
  const sched = {
    version: '1.0',
    project_name: 'Typed Links Demo',
    start_date: '2026-03-01',
    steps: [
      makeStep('A', { start_date: '2026-03-01', duration_days: 10 }), // 03-01..03-11
      // SS +2 from A: starts 03-03, dur 4 -> 03-03..03-07
      makeStep('B', {
        duration_days: 4,
        links: [{ pred_id: 'A', type: 'SS', lag_days: 2 }]
      }),
      // FF +1 from A: finishes 03-12, dur 5 -> starts 03-07..03-12
      makeStep('C', {
        duration_days: 5,
        links: [{ pred_id: 'A', type: 'FF', lag_days: 1 }]
      }),
      // SF +6 from A: finishes 03-01 + 6 = 03-07, dur 3 -> starts 03-04..03-07
      makeStep('D', {
        duration_days: 3,
        links: [{ pred_id: 'A', type: 'SF', lag_days: 6 }]
      }),
      // Multiple predecessors with distinct types & lags: FS+1 from B (03-08) vs FF+2 from C (fin 03-14 -> start 03-10)
      makeStep('E', {
        duration_days: 4,
        links: [
          { pred_id: 'B', type: 'FS', lag_days: 1 },
          { pred_id: 'C', type: 'FF', lag_days: 2 }
        ]
      })
    ]
  };

  const res = resolveScheduleDates(sched);
  const byId = new Map(res.schedule.steps.map((s) => [s.id, s]));

  assert.equal(byId.get('A').start_date, '2026-03-01');
  assert.equal(byId.get('A').end_date, '2026-03-11');
  assert.equal(byId.get('B').start_date, '2026-03-03');
  assert.equal(byId.get('B').end_date, '2026-03-07');
  assert.equal(byId.get('C').start_date, '2026-03-07');
  assert.equal(byId.get('C').end_date, '2026-03-12');
  assert.equal(byId.get('D').start_date, '2026-03-04');
  assert.equal(byId.get('D').end_date, '2026-03-07');
  // E driven by C FF+2 (03-10..03-14) over B FS+1 (03-08)
  assert.equal(byId.get('E').start_date, '2026-03-10');
  assert.equal(byId.get('E').end_date, '2026-03-14');
});

await test('CPM computes exact ES/EF/LS/LF, total float, free float, and critical path in calendar and workdays modes', () => {
  // Classic diamond network:
  //   A (5d) -> B (10d) -> D (4d)   [critical: 19d]
  //   A (5d) -> C (3d)  -> D (4d)   [float: 7d]
  const diamond = {
    version: '1.0',
    project_name: 'CPM Diamond',
    start_date: '2026-03-02',
    steps: [
      makeStep('A', { start_date: '2026-03-02', duration_days: 5 }),
      makeStep('B', { duration_days: 10, depends_on: ['A'] }),
      makeStep('C', { duration_days: 3, depends_on: ['A'] }),
      makeStep('D', { duration_days: 4, depends_on: ['B', 'C'] })
    ]
  };

  // 1) Calendar days
  const calRes = resolveScheduleDates(diamond);
  assert.deepEqual(calRes.criticalStepIds, ['A', 'B', 'D']);
  assert.equal(calRes.cpmByStepId.A.totalFloatDays, 0);
  assert.equal(calRes.cpmByStepId.B.totalFloatDays, 0);
  assert.equal(calRes.cpmByStepId.C.totalFloatDays, 7);
  assert.equal(calRes.cpmByStepId.C.freeFloatDays, 7);
  assert.equal(calRes.cpmByStepId.C.isCritical, false);
  assert.equal(calRes.cpmByStepId.D.totalFloatDays, 0);

  // 2) Working days (Mon-Fri): same logical floats in working days!
  const workRes = resolveScheduleDates({
    ...diamond,
    calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: [] }
  });
  assert.deepEqual(workRes.criticalStepIds, ['A', 'B', 'D']);
  assert.equal(workRes.cpmByStepId.A.totalFloatDays, 0);
  assert.equal(workRes.cpmByStepId.B.totalFloatDays, 0);
  assert.equal(workRes.cpmByStepId.C.totalFloatDays, 7);
  assert.equal(workRes.cpmByStepId.C.freeFloatDays, 7);
  assert.equal(workRes.cpmByStepId.D.totalFloatDays, 0);
  // A: Mon Mar 2 .. Fri Mar 6 (exclusive Sat Mar 7); B starts Mon Mar 9 (10 workdays -> Fri Mar 20, excl Sat Mar 21)
  const wById = new Map(workRes.schedule.steps.map((s) => [s.id, s]));
  assert.equal(wById.get('A').start_date, '2026-03-02');
  assert.equal(wById.get('A').end_date, '2026-03-07');
  assert.equal(wById.get('B').start_date, '2026-03-09');
  assert.equal(wById.get('B').end_date, '2026-03-21');
  assert.equal(wById.get('D').start_date, '2026-03-23');
});

await test('build4dVisualSnapshot supports As-Built realistic preset, per-task colors, and findUnlinkedElements', () => {
  const schedule = {
    version: '1.0',
    project_name: 'Visual Modes',
    start_date: '2026-04-01',
    steps: [
      makeStep('S1', { name: 'Footing', start_date: '2026-04-01', end_date: '2026-04-05', duration_days: 4, color: '#0099cc' }),
      makeStep('S2', { name: 'Columns', start_date: '2026-04-05', end_date: '2026-04-12', duration_days: 7, color: '#a855f7' }),
      makeStep('S3', { name: 'Roof', start_date: '2026-04-12', end_date: '2026-04-18', duration_days: 6, color: '#14b8a6' })
    ]
  };
  const matches = {
    S1: { m1: [10] },
    S2: { m1: [20] },
    S3: { m1: [30] }
  };

  // As-Built preset on 2026-04-08: S1 completed (original material -> no color override),
  // S2 active (highlighted), S3 pending (hidden), unscheduled -> 'default' (visible).
  const asBuilt = build4dVisualSnapshot(schedule, '2026-04-08', matches, ['m1'], {
    ghostPending: false,
    colorCompletedOriginal: true,
    useTaskColors: false,
    unscheduledMode: 'show'
  });
  const abDisp = asBuilt.displayByModel.get('m1');
  const abColors = asBuilt.colorsByModel.get('m1');
  assert.equal(abDisp.others, 'default');
  assert.equal(abDisp.entries.get(10), 'visible');
  assert.equal(abColors.has(10), false, 'completed keeps original IFC material in As-Built mode');
  assert.equal(abDisp.entries.get(20), 'visible');
  assert.equal(abColors.has(20), true, 'active element is highlighted');
  assert.equal(abDisp.entries.get(30), 'hidden', 'pending element is hidden in As-Built mode');
  assert.deepEqual(asBuilt.presentMatches.m1, [10, 20]);

  // Task Colors mode on 2026-04-08: S1 uses #0099cc, S2 uses #a855f7, legend shows task names.
  const taskColored = build4dVisualSnapshot(schedule, '2026-04-08', matches, ['m1'], {
    ghostPending: false,
    colorCompletedOriginal: false,
    useTaskColors: true,
    unscheduledMode: 'ghost'
  });
  const tcColors = taskColored.colorsByModel.get('m1');
  assert.equal(tcColors.get(10), hexToPackedRgba('#0099cc'));
  assert.equal(tcColors.get(20), hexToPackedRgba('#a855f7'));
  assert.ok(taskColored.legend.some((item) => item.label === 'Footing' && item.hex === '#0099cc'));
  assert.ok(taskColored.legend.some((item) => item.label === 'Columns' && item.hex === '#a855f7'));

  // findUnlinkedElements spots elements not matched by any task (ignoring IfcSpace).
  const models = [{ id: 'm1', name: 'Demo.ifc', status: 'ready', elementCount: 5 }];
  const spatialTrees = {
    m1: {
      root: {
        expressId: 1,
        type: 'IfcProject',
        name: 'P',
        elements: [
          { expressId: 10, type: 'IfcFooting', name: 'F1' },
          { expressId: 20, type: 'IfcColumn', name: 'C1' },
          { expressId: 30, type: 'IfcRoof', name: 'R1' },
          { expressId: 40, type: 'IfcWall', name: 'Unlinked Wall' },
          { expressId: 50, type: 'IfcSpace', name: 'Ignored Space' }
        ],
        children: []
      },
      unassigned: [{ expressId: 41, type: 'IfcBeam', name: 'Unlinked Beam' }]
    }
  };
  const unlinked = findUnlinkedElements(models, spatialTrees, matches);
  assert.equal(unlinked.totalElements, 5);
  assert.equal(unlinked.unlinkedCount, 2);
  assert.deepEqual(unlinked.unlinkedByModel.m1, [40, 41]);
});

await test('MS Project XML, CSV, and JSON round-trips preserve SS/FF/SF links, per-link lags, and WorkCalendar', () => {
  const original = resolveScheduleDates({
    version: '1.0',
    project_name: 'Exchange Typed Links',
    start_date: '2026-03-02',
    calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-03-04'] },
    steps: [
      makeStep('S1', { name: 'Excavation', start_date: '2026-03-02', duration_days: 5 }),
      makeStep('S2', {
        name: 'Lean concrete',
        duration_days: 4,
        links: [{ pred_id: 'S1', type: 'SS', lag_days: 2 }]
      }),
      makeStep('S3', {
        name: 'Backfill',
        duration_days: 3,
        links: [
          { pred_id: 'S1', type: 'FF', lag_days: 1 },
          { pred_id: 'S2', type: 'FS', lag_days: -1 }
        ]
      })
    ]
  }).schedule;

  // 1) JSON round-trip
  const fromJson = parseScheduleJson(serializeScheduleJson(original));
  assert.deepEqual(fromJson.calendar, original.calendar);
  assert.deepEqual(fromJson.steps[1].links, [{ pred_id: 'S1', type: 'SS', lag_days: 2 }]);
  assert.equal(fromJson.steps[2].links.length, 2);
  assert.equal(fromJson.steps[2].links[0].type, 'FF');
  assert.equal(fromJson.steps[2].links[1].lag_days, -1);

  // 2) CSV round-trip (typed token encoding in 13-col depends_on cell)
  const csv = exportScheduleCsv(original);
  assert.ok(csv.includes('S1:SS+2'));
  assert.ok(csv.includes('S1:FF+1;S2:FS-1'));
  const fromCsv = parseScheduleCsv(csv, original.project_name);
  assert.deepEqual(fromCsv.steps[1].links, [{ pred_id: 'S1', type: 'SS', lag_days: 2 }]);
  assert.deepEqual(fromCsv.steps[2].links, [
    { pred_id: 'S1', type: 'FF', lag_days: 1 },
    { pred_id: 'S2', type: 'FS', lag_days: -1 }
  ]);

  // 3) MS Project XML round-trip (preserves Type 0/1/2/3, per-link lags, and calendar tag)
  const xml = exportMsProjectXml(original);
  assert.ok(xml.includes('<Type>3</Type>'), 'SS link exports as MSP Type 3');
  assert.ok(xml.includes('<Type>0</Type>'), 'FF link exports as MSP Type 0');
  assert.ok(xml.includes('gubim4d-cal'), 'WorkCalendar metadata embedded in root task Notes');
  const { schedule: fromXml, warnings } = parseMsProjectXmlDetailed(xml);
  assert.ok(Object.values(warnings).flat().every((n) => n === 0), JSON.stringify(warnings));
  assert.deepEqual(fromXml.calendar, original.calendar);
  const xmlById = new Map(fromXml.steps.map((s) => [s.id, s]));
  assert.deepEqual(xmlById.get('S2').links, [{ pred_id: 'S1', type: 'SS', lag_days: 2 }]);
  assert.deepEqual(xmlById.get('S3').links, [
    { pred_id: 'S1', type: 'FF', lag_days: 1 },
    { pred_id: 'S2', type: 'FS', lag_days: -1 }
  ]);
  assert.equal(xmlById.get('S3').start_date, original.steps[2].start_date);
  assert.equal(xmlById.get('S3').end_date, original.steps[2].end_date);
});

await test('schedule4dStore supports undo/redo, presets, typed links, GUID linking, and P1 persistence of calendar/preset', async () => {
  const store = createSchedule4dStore();
  assert.equal(store.getState().canUndo, false);
  assert.equal(store.getState().canRedo, false);

  store.setSchedule({
    version: '1.0',
    project_name: 'Store Test',
    start_date: '2026-05-01',
    steps: [makeStep('T1', { start_date: '2026-05-01', duration_days: 5 })]
  });
  assert.equal(store.getState().canUndo, true);

  store.upsertStep(makeStep('T2', { start_date: '2026-05-01', duration_days: 4 }));
  store.addStepLink('T2', { pred_id: 'T1', type: 'SS', lag_days: 2 });
  assert.equal(store.getState().schedule.steps[1].start_date, '2026-05-03');

  // GUID linking & unlinking
  store.linkGuidsToStep('T1', ['GUID-A', 'GUID-B']);
  assert.deepEqual(store.getState().schedule.steps[0].ifc_guids, ['GUID-A', 'GUID-B']);
  store.unlinkGuidsFromStep('T1', ['GUID-A']);
  assert.deepEqual(store.getState().schedule.steps[0].ifc_guids, ['GUID-B']);

  // Undo restores GUID-A, redo unlinks it again
  assert.equal(store.undo(), true);
  assert.deepEqual(store.getState().schedule.steps[0].ifc_guids, ['GUID-A', 'GUID-B']);
  assert.equal(store.getState().canRedo, true);
  assert.equal(store.redo(), true);
  assert.deepEqual(store.getState().schedule.steps[0].ifc_guids, ['GUID-B']);

  // Visual presets toggle expected display flags
  store.setVisualPreset('as-built');
  assert.equal(store.getState().visualPreset, 'as-built');
  assert.equal(store.getState().ghostPending, false);
  assert.equal(store.getState().colorCompletedOriginal, true);
  assert.equal(store.getState().unscheduledMode, 'show');

  store.setVisualPreset('task-colors');
  assert.equal(store.getState().useTaskColors, true);

  // Calendar + visualPreset persist cleanly through IndexedDB sessionSync
  store.setCalendar({ mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-05-01'] });
  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);
  const stop1 = startSessionSync(
    persistence,
    {
      views: createViewsStore(),
      bcf: createBcfStore(),
      clash: createClashStore(),
      workspace: createWorkspaceStore(),
      schedule4d: store
    },
    5
  );
  await new Promise((r) => setTimeout(r, 25));
  // Trigger a date change after hydration so sessionSync flushes current store state
  store.setActiveDate('2026-05-04');
  await new Promise((r) => setTimeout(r, 30));
  stop1();

  const hydratedStore = createSchedule4dStore();
  const stop2 = startSessionSync(
    persistence,
    {
      views: createViewsStore(),
      bcf: createBcfStore(),
      clash: createClashStore(),
      workspace: createWorkspaceStore(),
      schedule4d: hydratedStore
    },
    5
  );
  await new Promise((r) => setTimeout(r, 30));
  stop2();

  assert.equal(hydratedStore.getState().visualPreset, 'task-colors');
  assert.equal(hydratedStore.getState().useTaskColors, true);
  assert.deepEqual(hydratedStore.getState().schedule.calendar, {
    mode: 'workdays',
    workdays: [1, 2, 3, 4, 5],
    holidays: ['2026-05-01']
  });
  assert.equal(hydratedStore.getState().schedule.steps[1].links[0].type, 'SS');
});

await test('MS Project XML: the project calendar and the install settings are read', async () => {
  const weekDay = (type, works) => `<WeekDay><DayType>${type}</DayType><DayWorking>${works}</DayWorking></WeekDay>`;
  const holiday = (from, to, type) =>
    `<Exception><TimePeriod><FromDate>${from}T00:00:00</FromDate><ToDate>${to}T23:59:00</ToDate></TimePeriod><Type>${type}</Type><DayWorking>0</DayWorking></Exception>`;
  const project = (calendar, format = 7) => `<?xml version="1.0"?><Project xmlns="http://schemas.microsoft.com/project">
    <Name>P</Name><StartDate>2026-01-05T08:00:00</StartDate><CalendarUID>3</CalendarUID>${calendar}
    <Tasks><Task><UID>1</UID><ID>1</ID><Name>T</Name><OutlineLevel>1</OutlineLevel><Start>2026-01-05T08:00:00</Start>
    <Finish>2026-01-16T17:00:00</Finish><Duration>PT80H0M0S</Duration><DurationFormat>${format}</DurationFormat></Task></Tasks></Project>`;
  const calendar = `<Calendars><Calendar><UID>9</UID><IsBaseCalendar>1</IsBaseCalendar></Calendar><Calendar><UID>3</UID><WeekDays>${
    [1, 7].map((d) => weekDay(d, 0)).join('') + [2, 3, 4, 5, 6].map((d) => weekDay(d, 1)).join('')
  }</WeekDays><Exceptions>${holiday('2026-04-02', '2026-04-03', 1)}${holiday('2026-01-01', '2030-12-31', 6)}</Exceptions></Calendar></Calendars>`;

  const read = parseMsProjectXmlDetailed(project(calendar)).schedule;
  assert.deepEqual(read.calendar, { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-04-02', '2026-04-03'] });
  assert.equal(parseMsProjectXmlDetailed(project('')).schedule.calendar, undefined);
  assert.equal(parseMsProjectXmlDetailed(project(calendar, 8)).schedule.calendar, undefined, 'elapsed days');

  const install = { method: 'precast', maneuver: 'tilt-up', clearance_m: 0.2 };
  const back = parseMsProjectXmlDetailed(
    exportMsProjectXml({ ...read, steps: read.steps.map((s) => ({ ...s, install })) })
  ).schedule;
  assert.deepEqual(back.steps[0].install, install);
});

const plan = (steps, extra = {}) =>
  resolveScheduleDates({ version: '1.0', project_name: 'C', start_date: '2026-01-05', steps, ...extra });
const fs = (pred_id, lag_days = 0) => ({ pred_id, type: 'FS', lag_days });

await test('date constraints: which ones move a task, and which ones only turn the float negative', () => {
  const run = (constraint, extra = {}) => {
    const r = plan([
      makeStep('A', { start_date: '2026-01-05', duration_days: 10 }), // A ends on the 14th
      makeStep('B', { duration_days: 5, links: [fs('A')], constraint, ...extra })
    ]);
    const b = r.schedule.steps[1];
    return [b.start_date, r.cpmByStepId.A.totalFloatDays, r.cpmByStepId.B.totalFloatDays];
  };
  assert.deepEqual(run(undefined), ['2026-01-15', 0, 0]);
  assert.deepEqual(run({ type: 'SNET', date: '2026-01-20' }), ['2026-01-20', 5, 0]);
  assert.deepEqual(run({ type: 'SNET', date: '2026-01-10' }), ['2026-01-15', 0, 0], 'never before its links');
  assert.deepEqual(run({ type: 'FNET', date: '2026-01-24' }), ['2026-01-20', 5, 0], 'the 24th is the last day');
  assert.deepEqual(run({ type: 'FNLT', date: '2026-01-19' }), ['2026-01-15', 0, 0], 'just on time');
  assert.deepEqual(run({ type: 'FNLT', date: '2026-01-17' }), ['2026-01-15', -2, -2]);
  assert.deepEqual(run({ type: 'SNLT', date: '2026-01-12' }), ['2026-01-15', -3, -3]);
  assert.deepEqual(run(undefined, { deadline: '2026-01-17' }), ['2026-01-15', -2, -2]);
  assert.deepEqual(run({ type: 'MSO', date: '2026-01-12' }), ['2026-01-12', -3, 0], 'against its links');
  assert.deepEqual(run({ type: 'MFO', date: '2026-01-16' }), ['2026-01-12', -3, 0]);

  // Without links the constraint sets the date; a deadline on a working calendar counts working days.
  const free = plan([makeStep('A', { start_date: '2026-01-05', constraint: { type: 'MFO', date: '2026-01-30' } })]);
  assert.equal(free.schedule.steps[0].end_date, '2026-01-31');
  const work = plan(
    [
      makeStep('A', { start_date: '2026-01-05', duration_days: 5, deadline: '2026-01-07' }),
      makeStep('M', { duration_days: 0, links: [fs('A')], deadline: '2026-01-09' })
    ],
    { calendar: { mode: 'workdays' } }
  );
  assert.equal(work.cpmByStepId.A.totalFloatDays, -2);
  assert.equal(work.schedule.steps[1].start_date, '2026-01-12');
  assert.ok(Object.is(work.cpmByStepId.M.totalFloatDays, 0), 'done on Friday: on time');
});

await test('constraints and deadlines survive JSON, CSV, MS Project XML and the saved session', async () => {
  const { sanitizeSchedule4dPayload, SESSION_SCHEMA_VERSION: version } = await import('../src/infrastructure/storage/sessionDb.ts');
  for (const calendar of [undefined, { mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6], holidays: ['2026-01-06'] }]) {
    const types = ['SNET', 'SNLT', 'FNET', 'FNLT', 'MSO', 'MFO'];
    const original = plan(
      [
        makeStep('A', { start_date: '2026-01-07', duration_days: 4 }),
        ...types.map((type, i) =>
          makeStep(`C${i}`, { duration_days: 3, links: [fs('A')], constraint: { type, date: '2026-01-21' }, deadline: '2026-01-30' })
        ),
        makeStep('M', { duration_days: 0, links: [fs('A')], constraint: { type: 'MFO', date: '2026-01-21' } })
      ],
      calendar ? { calendar } : {}
    ).schedule;
    const pick = (s) => s.steps.map((x) => [x.id, x.start_date, x.end_date, x.constraint, x.deadline, x.links]);
    assert.deepEqual(pick(parseScheduleJson(serializeScheduleJson(original))), pick(original));
    const xml = parseMsProjectXmlDetailed(exportMsProjectXml(original));
    assert.deepEqual(pick(xml.schedule), pick(original));
    assert.deepEqual(xml.schedule.calendar, calendar);
    assert.ok(Object.values(xml.warnings).flat().every((n) => n === 0), JSON.stringify(xml.warnings));
    assert.deepEqual(pick(sanitizeSchedule4dPayload({ version, data: { schedule: original } }).schedule), pick(original));
    if (!calendar) assert.deepEqual(pick(parseScheduleCsv(exportScheduleCsv(original), 'C')), pick(original));
  }
});

await test('MS Project export: tasks finish on their last working day, on a real calendar', () => {
  const xml = exportMsProjectXml(
    plan([makeStep('A', { start_date: '2026-01-05', duration_days: 4 })], {
      calendar: { mode: 'workdays', holidays: ['2026-01-06'] }
    }).schedule
  );
  assert.deepEqual([...new Set(xml.match(/<Finish>.*?<\/Finish>/g))], ['<Finish>2026-01-09T17:00:00</Finish>']); // Friday
  assert.match(xml, /<FinishDate>2026-01-09T17:00:00/);
  assert.equal(xml.match(/<DayWorking>1<\/DayWorking>/g).length, 5);
  assert.match(xml, /<FromDate>2026-01-06T00:00:00/);
  assert.match(xml, /<ConstraintType>4<\/ConstraintType>\s*<ConstraintDate>2026-01-05T08:00:00/, 'keeps its start');
  // A calendar edited in MS Project wins over the note this program left.
  const edited = xml.replace('<DayType>7</DayType><DayWorking>0', '<DayType>7</DayType><DayWorking>1').replace(/(<DayType>7<\/DayType>\s*<DayWorking>)0/, '$11');
  assert.deepEqual(parseMsProjectXmlDetailed(edited).schedule.calendar.workdays, [1, 2, 3, 4, 5, 6]);
});

await test('MS Project import: constraints, nested summaries, links to summaries and warnings', () => {
  const task = (uid, name, level, summary, start, inner = '') =>
    `<Task><UID>${uid}</UID><Name>${name}</Name><WBS>${uid}</WBS><OutlineLevel>${level}</OutlineLevel><Summary>${summary}</Summary>` +
    `<Start>${start}</Start><Duration>PT40H0M0S</Duration><DurationFormat>7</DurationFormat>${inner}</Task>`;
  const link = (uid, type = 1) => `<PredecessorLink><PredecessorUID>${uid}</PredecessorUID><Type>${type}</Type></PredecessorLink>`;
  const read = (tasks) =>
    parseMsProjectXmlDetailed(`<Project><Name>P</Name><StartDate>2026-01-05T08:00:00</StartDate><Tasks>${tasks}</Tasks></Project>`);
  const D5 = '2026-01-05T08:00:00';
  const D10 = '2026-01-10T08:00:00';

  const { schedule, warnings } = read(
    task(1, 'Tower', 1, 1, D5) +
      task(2, 'Floor 1', 2, 1, D5) +
      task(3, 'Columns', 3, 0, D5, '<PercentComplete>50</PercentComplete>') +
      task(4, 'Slab', 3, 0, D10, link(3)) +
      task(5, 'Lift', 2, 0, D5) +
      task(6, 'Roof', 1, 1, '2026-01-15T08:00:00', link(2)) +
      task(7, 'Deck', 2, 0, '2026-01-15T08:00:00') +
      task(8, 'Cover', 2, 0, '2026-01-20T08:00:00', link(7)) +
      task(9, 'Handover', 1, 0, '2026-03-02T08:00:00', link(6) + '<ConstraintType>4</ConstraintType><ConstraintDate>2026-03-02T08:00:00</ConstraintDate>') +
      task(10, 'Late', 1, 0, D5, '<ConstraintType>1</ConstraintType>')
  );
  const by = new Map(schedule.steps.map((s) => [s.name, s]));
  assert.deepEqual(
    ['Columns', 'Lift', 'Deck'].map((n) => by.get(n).phase),
    ['Tower / Floor 1', 'Tower', 'Roof']
  );
  assert.equal(by.get('Handover').phase, by.get('Late').phase, 'back at the top level');
  assert.notEqual(by.get('Handover').phase, 'Roof');
  assert.deepEqual(by.get('Deck').links, [fs('4')], 'only the last task of the floor, into the first of the roof');
  assert.deepEqual(by.get('Cover').links, [fs('7')]);
  assert.deepEqual(by.get('Handover').links, [fs('8')]);
  assert.equal(by.get('Handover').start_date, '2026-03-02');
  assert.deepEqual(warnings, {
    nonFinishToStartLinks: 0,
    inactiveTasks: 0,
    percentLags: 0,
    summaryLinks: 2,
    unsupportedConstraints: 1,
    droppedResources: 0,
    droppedAssignments: 0,
    calendarExceptions: 0,
    droppedCosts: 0,
    movedTasks: []
  });

  const manual = read(task(1, 'A', 1, 0, D5) + task(2, 'B', 1, 0, D5, link(1) + '<Manual>1</Manual>'));
  assert.deepEqual([manual.schedule.steps[1].start_date, manual.warnings.movedTasks], ['2026-01-05', []]);
  const shifted = read(task(1, 'A', 1, 0, D5) + task(2, 'B', 1, 0, D5, link(1)));
  assert.equal(shifted.warnings.movedTasks.length, 1);
});

await test('linkCandidateStart and constraintStart give the start that the engine sets', () => {
  const calendar = { mode: 'workdays', holidays: ['2026-01-06'] };
  const solve = (steps) =>
    Object.fromEntries(plan(steps, { calendar }).schedule.steps.map((s) => [s.id, s]));

  // Tue 6 January is a holiday: A works from Mon 5 to Fri 9.
  const a = makeStep('A', { duration_days: 4, start_date: '2026-01-05' });
  const expected = [
    ['FS', 0, '2026-01-12'],
    ['FS', 2, '2026-01-14'],
    ['FS', -2, '2026-01-08'],
    ['SS', 1, '2026-01-07'],
    ['FF', 0, '2026-01-07'],
    ['FF', 2, '2026-01-09'],
    ['SF', 5, '2026-01-08']
  ];
  for (const [type, lag_days, start] of expected) {
    const link = { pred_id: 'A', type, lag_days };
    const by = solve([a, makeStep('B', { duration_days: 3, links: [link] })]);
    const label = `${type} ${lag_days}`;
    assert.equal(linkCandidateStart(link, by.A, 3, calendar), start, label);
    assert.equal(by.B.start_date, start, label);
  }

  // Of several links, the latest candidate wins.
  const links = [
    { pred_id: 'A', type: 'SS', lag_days: 1 },
    { pred_id: 'A', type: 'FS', lag_days: 0 }
  ];
  const by = solve([a, makeStep('B', { duration_days: 3, links })]);
  const candidates = links.map((l) => linkCandidateStart(l, by.A, 3, calendar));
  assert.deepEqual(candidates, ['2026-01-07', '2026-01-12']);
  assert.equal(by.B.start_date, '2026-01-12');

  // Finish constraints count back from their last day; the "no later than" ones impose no start.
  const constrained = (type) =>
    makeStep('C', { duration_days: 3, start_date: '2026-01-05', constraint: { type, date: '2026-01-16' } });
  for (const [type, start] of [['SNET', '2026-01-16'], ['MSO', '2026-01-16'], ['FNET', '2026-01-14'], ['MFO', '2026-01-14']]) {
    assert.equal(constraintStart(constrained(type), calendar), start, type);
    assert.equal(solve([constrained(type)]).C.start_date, start, type);
  }
  for (const type of ['SNLT', 'FNLT']) assert.equal(constraintStart(constrained(type), calendar), null, type);
  assert.equal(constraintStart(a, calendar), null);
});

console.log(`ALL T190 GANTT ENGINE TESTS PASSED (${passed})`);
