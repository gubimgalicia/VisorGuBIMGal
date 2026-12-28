// Unit tests for S4D: 4D construction schedule engine (FS dependencies, lag, cycle safety,
// phase anchor groups, step lifecycle states, F6/GUID/Pset/class/storey element matching,
// 3D visual snapshot + presentMatches for date-filtered clash detection, IFC auto-generation,
// JSON / MS Project XML / 13-column CSV interchange, and P1 IndexedDB session persistence).
// Run: node --experimental-strip-types test/t183-schedule-4d-s4d-test.mjs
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
  addDaysIso,
  build4dVisualSnapshot,
  diffDaysIso,
  evaluateStepState,
  filterClashSetsBy4d,
  generateScheduleFromModel,
  resolveScheduleDates,
  resolveScheduleElementMatches,
  stepMatchesAreEmpty
} = await import('../src/domain/schedule4d/schedule.ts');
const {
  exportMsProjectXml,
  exportScheduleCsv,
  parseMsProjectXml,
  parseMsProjectXmlDetailed,
  parseScheduleCsv,
  parseScheduleJson,
  SCHEDULE_CSV_COLUMNS,
  serializeScheduleJson
} = await import('../src/domain/schedule4d/exchange.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const {
  createMemorySessionBackend,
  createSessionPersistence,
  sanitizeSchedule4dPayload
} = await import('../src/infrastructure/storage/sessionDb.ts');
const { clearSessionAndReset, startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createWorkspaceStore } = await import('../src/ui/stores/workspaceStore.ts');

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

function makeSampleSchedule() {
  return {
    version: '1.0',
    project_name: 'Obra Demo 4D',
    start_date: '2026-03-01',
    steps: [
      {
        id: 'step-01',
        name: 'Demolición nave auxiliar',
        phase: 'Fase 0 - Previos',
        kind: 'demolish',
        start_date: '2026-03-01',
        end_date: '2026-03-06',
        duration_days: 5,
        depends_on: [],
        lag_days: 0,
        ifc_guids: ['GUID-OLD-1'],
        notes: 'Retirada previa'
      },
      {
        id: 'step-02',
        name: 'Cimentación',
        phase: 'Fase 1 - Estructura',
        kind: 'construct',
        start_date: '2026-03-01',
        end_date: '2026-03-11',
        duration_days: 10,
        depends_on: ['step-01'],
        lag_days: 2,
        ifc_classes: ['IfcFooting'],
        ifc_guids: [],
        notes: 'Zapata corrida, hormigón HA-30'
      },
      {
        id: 'step-03',
        name: 'Cimbra provisional',
        phase: 'Fase 1 - Estructura',
        kind: 'temporary',
        start_date: '2026-03-01',
        end_date: '2026-03-11',
        duration_days: 6,
        depends_on: ['step-02'],
        lag_days: -2,
        ifc_guids: [],
        pset_filter: { pset: 'Pset_Obra4D', property: 'Fase4D', value: 'Cimbra' }
      },
      {
        id: 'step-04',
        name: 'Pilares Planta 1',
        phase: 'Fase 1 - Estructura',
        kind: 'construct',
        start_date: '2026-03-01',
        end_date: '2026-03-11',
        duration_days: 8,
        depends_on: ['step-02'],
        lag_days: 0,
        ifc_guids: [],
        storey: 'Planta 1',
        ifc_classes: ['IfcColumn']
      }
    ]
  };
}

await test('resolveScheduleDates propagates FS dependencies, positive/negative lag, and phase anchor groups', () => {
  const res = resolveScheduleDates(makeSampleSchedule());
  assert.equal(res.cyclicStepIds.length, 0);

  const byId = new Map(res.schedule.steps.map((s) => [s.id, s]));
  // step-01: 2026-03-01 .. 2026-03-06 (5 days)
  assert.equal(byId.get('step-01').start_date, '2026-03-01');
  assert.equal(byId.get('step-01').end_date, '2026-03-06');
  // step-02: after step-01 (03-06) + 2d lag = 2026-03-08 .. 2026-03-18 (10 days)
  assert.equal(byId.get('step-02').start_date, '2026-03-08');
  assert.equal(byId.get('step-02').end_date, '2026-03-18');
  // step-03: after step-02 (03-18) - 2d lead = 2026-03-16 .. 2026-03-22 (6 days)
  assert.equal(byId.get('step-03').start_date, '2026-03-16');
  assert.equal(byId.get('step-03').end_date, '2026-03-22');
  // step-04: after step-02 (03-18) + 0d = 2026-03-18 .. 2026-03-26 (8 days)
  assert.equal(byId.get('step-04').start_date, '2026-03-18');
  assert.equal(byId.get('step-04').end_date, '2026-03-26');

  assert.equal(res.minDate, '2026-03-01');
  assert.equal(res.maxDate, '2026-03-26');
  assert.equal(res.totalDays, diffDaysIso('2026-03-01', '2026-03-26'));
  assert.equal(addDaysIso('2026-03-01', res.totalDays), '2026-03-26');

  const phase1 = res.phaseGroups.find((g) => g.phase === 'Fase 1 - Estructura');
  assert.ok(phase1);
  assert.equal(phase1.anchor_id, 'step-02');
  assert.equal(phase1.terminal_id, 'step-04');
  assert.equal(phase1.start_date, '2026-03-08');
  assert.equal(phase1.end_date, '2026-03-26');
});

await test('resolveScheduleDates detects dependency cycles safely without infinite loops', () => {
  const cyclic = {
    version: '1.0',
    project_name: 'Ciclo Demo',
    start_date: '2026-04-01',
    steps: [
      {
        id: 'a',
        name: 'Paso A',
        phase: 'P1',
        kind: 'construct',
        start_date: '2026-04-01',
        end_date: '2026-04-05',
        duration_days: 4,
        depends_on: ['b'],
        lag_days: 0,
        ifc_guids: []
      },
      {
        id: 'b',
        name: 'Paso B',
        phase: 'P1',
        kind: 'construct',
        start_date: '2026-04-02',
        end_date: '2026-04-06',
        duration_days: 4,
        depends_on: ['a'],
        lag_days: 0,
        ifc_guids: []
      }
    ]
  };
  const res = resolveScheduleDates(cyclic);
  assert.deepEqual(res.cyclicStepIds.sort(), ['a', 'b']);
  assert.equal(res.schedule.steps.length, 2);
});

await test('evaluateStepState handles construct, demolish, and temporary lifecycles', () => {
  const c = { kind: 'construct', start_date: '2026-05-10', end_date: '2026-05-20' };
  assert.equal(evaluateStepState(c, '2026-05-09'), 'pending');
  assert.equal(evaluateStepState(c, '2026-05-10'), 'active');
  assert.equal(evaluateStepState(c, '2026-05-19'), 'active');
  assert.equal(evaluateStepState(c, '2026-05-20'), 'completed');

  const d = { kind: 'demolish', start_date: '2026-05-10', end_date: '2026-05-20' };
  assert.equal(evaluateStepState(d, '2026-05-09'), 'completed');
  assert.equal(evaluateStepState(d, '2026-05-10'), 'active');
  assert.equal(evaluateStepState(d, '2026-05-20'), 'removed');

  const tmp = { kind: 'temporary', start_date: '2026-05-10', end_date: '2026-05-20' };
  assert.equal(evaluateStepState(tmp, '2026-05-09'), 'pending');
  assert.equal(evaluateStepState(tmp, '2026-05-15'), 'active');
  assert.equal(evaluateStepState(tmp, '2026-05-20'), 'removed');
});

await test('resolveScheduleElementMatches & build4dVisualSnapshot link F6 sets, GUIDs, Psets, classes/storeys and filter on-site elements', async () => {
  const model = { id: 'm1', name: 'ModeloDemo.ifc', status: 'ready', elementCount: 5 };
  const spatialTree = {
    root: {
      expressId: 1,
      type: 'IfcProject',
      name: 'Proyecto',
      elements: [],
      children: [
        {
          expressId: 2,
          type: 'IfcBuildingStorey',
          name: 'Cimentación',
          elements: [
            { expressId: 10, type: 'IfcWall', name: 'Muro existente' },
            { expressId: 20, type: 'IfcFooting', name: 'Zapata Z1' }
          ],
          children: []
        },
        {
          expressId: 3,
          type: 'IfcBuildingStorey',
          name: 'Planta 1',
          elements: [
            { expressId: 30, type: 'IfcBuildingElementProxy', name: 'Cimbra C1' },
            { expressId: 40, type: 'IfcColumn', name: 'Pilar P1' },
            { expressId: 50, type: 'IfcSlab', name: 'Forjado F1' }
          ],
          children: []
        }
      ]
    },
    unassigned: []
  };

  const detailsById = new Map([
    [10, { globalId: 'GUID-OLD-1', propertySets: [] }],
    [20, { globalId: 'GUID-FTG-1', propertySets: [] }],
    [
      30,
      {
        globalId: 'GUID-TMP-1',
        propertySets: [{ name: 'Pset_Obra4D', properties: [{ name: 'Fase4D', value: 'Cimbra' }] }]
      }
    ],
    [40, { globalId: 'GUID-COL-1', propertySets: [] }],
    [50, { globalId: 'GUID-SLAB-1', propertySets: [] }]
  ]);

  const fakeKernel = {
    async getElementDetails(ref) {
      return detailsById.get(ref.expressId) ?? null;
    },
    async findElements() {
      return [];
    },
    async elementMesh() {
      return null;
    }
  };

  const f6Set = {
    id: 'set-slabs',
    name: 'Forjados P1',
    colorHex: '#2563eb',
    logic: 'all',
    criteria: [{ kind: 'class', value: 'IfcSlab' }]
  };

  const resolved = resolveScheduleDates({
    ...makeSampleSchedule(),
    steps: [
      ...makeSampleSchedule().steps,
      {
        id: 'step-05',
        name: 'Forjado Planta 1',
        phase: 'Fase 1 - Estructura',
        kind: 'construct',
        start_date: '2026-03-26',
        end_date: '2026-04-02',
        duration_days: 7,
        depends_on: ['step-04'],
        lag_days: 0,
        ifc_guids: [],
        selection_set_id: 'set-slabs'
      }
    ]
  });

  const matches = await resolveScheduleElementMatches(resolved.schedule, {
    models: [model],
    spatialTrees: { m1: spatialTree },
    kernel: fakeKernel,
    selectionSets: [f6Set]
  });

  assert.deepEqual(matches['step-01']?.m1, [10]);
  assert.deepEqual(matches['step-02']?.m1, [20]);
  assert.deepEqual(matches['step-03']?.m1, [30]);
  assert.deepEqual(matches['step-04']?.m1, [40]);
  assert.deepEqual(matches['step-05']?.m1, [50]);

  // Snapshot on 2026-03-19:
  // - step-01 (demolish 03-01..03-06) -> removed (hidden, NOT present)
  // - step-02 (construct 03-08..03-18) -> completed (visible, present)
  // - step-03 (temporary 03-16..03-22) -> active (visible, present)
  // - step-04 (construct 03-18..03-26) -> active (visible, present)
  // - step-05 (construct 03-26..04-02) -> pending (ghost, NOT present)
  const snap = build4dVisualSnapshot(resolved.schedule, '2026-03-19', matches, ['m1'], {
    ghostPending: true,
    colorCompletedOriginal: false,
    unscheduledMode: 'ghost'
  });

  const disp = snap.displayByModel.get('m1');
  assert.ok(disp);
  assert.equal(disp.entries.get(10), 'hidden');
  assert.equal(disp.entries.get(20), 'visible');
  assert.equal(disp.entries.get(30), 'visible');
  assert.equal(disp.entries.get(40), 'visible');
  assert.equal(disp.entries.get(50), 'ghost');
  assert.equal(disp.others, 'ghost');

  assert.deepEqual(snap.presentMatches.m1, [20, 30, 40]);
  assert.equal(snap.counts.removed, 1);
  assert.equal(snap.counts.completed, 1);
  assert.equal(snap.counts.active, 2);
  assert.equal(snap.counts.pending, 1);
  assert.ok(snap.legend.length >= 3);
});

await test('generateScheduleFromModel creates chained schedules by storey, class, and selectionSets', () => {
  const spatialTree = {
    root: {
      expressId: 1,
      type: 'IfcProject',
      name: 'P',
      elements: [],
      children: [
        {
          expressId: 2,
          type: 'IfcBuildingStorey',
          name: 'Nivel 0',
          elements: [{ expressId: 10, type: 'IfcFooting', name: 'Z1' }],
          children: []
        },
        {
          expressId: 3,
          type: 'IfcBuildingStorey',
          name: 'Nivel 1',
          elements: [
            { expressId: 11, type: 'IfcColumn', name: 'P1' },
            { expressId: 12, type: 'IfcWall', name: 'M1' }
          ],
          children: []
        }
      ]
    },
    unassigned: []
  };

  const model = { id: 'm1', fileName: 'ModeloDemo.ifc', status: 'ready' };

  const byStorey = generateScheduleFromModel([model], { m1: spatialTree }, 'storey', {
    projectName: 'Demo',
    startDate: '2026-06-01',
    defaultDurationDays: 10
  });
  assert.equal(byStorey.steps.length, 2);
  assert.deepEqual(byStorey.steps[1].depends_on, [byStorey.steps[0].id]);
  assert.equal(byStorey.steps[0].start_date, '2026-06-01');
  assert.equal(byStorey.steps[1].start_date, '2026-06-11');

  const byClass = generateScheduleFromModel([model], { m1: spatialTree }, 'class', {
    projectName: 'Demo',
    startDate: '2026-06-01',
    defaultDurationDays: 5
  });
  assert.equal(byClass.steps.length, 3);
  // IfcFooting should be scheduled before IfcColumn and IfcWall
  assert.deepEqual(byClass.steps[0].ifc_classes, ['IfcFooting']);

  const bySets = generateScheduleFromModel([model], { m1: spatialTree }, 'selectionSets', {
    projectName: 'Demo',
    startDate: '2026-06-01',
    defaultDurationDays: 7,
    selectionSets: [
      { id: 's1', name: 'Lote A', colorHex: '#2563eb', logic: 'all', criteria: [] },
      { id: 's2', name: 'Lote B', colorHex: '#10b981', logic: 'all', criteria: [] }
    ]
  });
  assert.equal(bySets.steps.length, 2);
  assert.equal(bySets.steps[0].selection_set_id, 's1');
  assert.equal(bySets.steps[1].selection_set_id, 's2');
});

await test('JSON, 13-column CSV, and MS Project XML round-trips preserve dependencies, lags, phases, and metadata', () => {
  const original = resolveScheduleDates(makeSampleSchedule()).schedule;

  // 1) JSON round-trip + bare array compatibility
  const jsonText = serializeScheduleJson(original);
  const fromJson = parseScheduleJson(jsonText);
  assert.equal(fromJson.project_name, original.project_name);
  assert.equal(fromJson.steps.length, original.steps.length);
  assert.deepEqual(fromJson.steps[1].depends_on, ['step-01']);
  assert.equal(fromJson.steps[1].lag_days, 2);
  assert.equal(fromJson.steps[2].pset_filter?.property, 'Fase4D');

  const fromBareArray = parseScheduleJson(JSON.stringify(original.steps));
  assert.equal(fromBareArray.steps.length, original.steps.length);

  // 2) 13-column CSV round-trip (UTF-8 BOM for Excel)
  assert.equal(SCHEDULE_CSV_COLUMNS.length, 13);
  const csvText = exportScheduleCsv(original);
  assert.ok(csvText.startsWith('\uFEFF'));
  const csvHeader = csvText.replace(/^\uFEFF/, '').split(/\r?\n/)[0];
  assert.equal(csvHeader, SCHEDULE_CSV_COLUMNS.join(','));
  const fromCsv = parseScheduleCsv(csvText, 'Desde CSV');
  assert.equal(fromCsv.steps.length, original.steps.length);
  assert.equal(fromCsv.steps[0].kind, 'demolish');
  assert.deepEqual(fromCsv.steps[0].ifc_guids, ['GUID-OLD-1']);
  assert.equal(fromCsv.steps[1].notes, 'Zapata corrida, hormigón HA-30');
  assert.deepEqual(fromCsv.steps[1].depends_on, ['step-01']);
  assert.equal(fromCsv.steps[1].lag_days, 2);
  assert.equal(fromCsv.steps[2].lag_days, -2);
  assert.deepEqual(fromCsv.steps[2].pset_filter, {
    pset: 'Pset_Obra4D',
    property: 'Fase4D',
    value: 'Cimbra'
  });

  // 3) MS Project XML round-trip (including phase summary anchor/terminal + PredecessorLink + LinkLag)
  const xmlText = exportMsProjectXml(original);
  assert.ok(xmlText.includes('<Summary>1</Summary>'));
  assert.ok(xmlText.includes('anchor_id'));
  assert.ok(xmlText.includes('terminal_id'));
  assert.ok(xmlText.includes('<PredecessorLink>'));
  assert.ok(xmlText.includes('<LinkLag>'));

  const fromXml = parseMsProjectXml(xmlText);
  assert.equal(fromXml.project_name, original.project_name);
  assert.equal(fromXml.steps.length, original.steps.length);
  const xmlById = new Map(fromXml.steps.map((s) => [s.id, s]));
  assert.equal(xmlById.get('step-01')?.kind, 'demolish');
  assert.deepEqual(xmlById.get('step-01')?.ifc_guids, ['GUID-OLD-1']);
  assert.deepEqual(xmlById.get('step-02')?.depends_on, ['step-01']);
  assert.equal(xmlById.get('step-02')?.lag_days, 2);
  assert.equal(xmlById.get('step-03')?.kind, 'temporary');
  assert.equal(xmlById.get('step-03')?.lag_days, -2);
  assert.equal(xmlById.get('step-03')?.pset_filter?.property, 'Fase4D');
  assert.equal(xmlById.get('step-04')?.storey, 'Planta 1');

  // Calendar days go out as days of a week with seven working days, so MS Project does not stretch
  // them over weekends and shows the real last day of each task.
  assert.equal(xmlText.match(/<DayWorking>1<\/DayWorking>/g).length, 7);
  assert.equal(fromXml.calendar, undefined);
  assert.match(xmlText, /<LinkLag>9600<\/LinkLag>\s*<LagFormat>7<\/LagFormat>/); // +2 days
  assert.match(xmlText, /<LinkLag>-9600<\/LinkLag>/);
});

await test('MS Project import reads working vs elapsed time, MinutesPerDay, and warns on non-FS links and % lags', () => {
  const task = (uid, name, inner = '') =>
    `<Task><UID>${uid}</UID><ID>${uid}</ID><Name>${name}</Name><OutlineLevel>1</OutlineLevel>` +
    `<Summary>0</Summary><Start>2026-03-02T08:00:00</Start>${inner}</Task>`;
  const xml = (minutesPerDay, tasks) =>
    `<?xml version="1.0"?><Project xmlns="http://schemas.microsoft.com/project"><Name>Obra</Name>` +
    `<StartDate>2026-03-02T08:00:00</StartDate>${minutesPerDay}<Tasks>${tasks}</Tasks></Project>`;

  const { schedule, warnings } = parseMsProjectXmlDetailed(
    xml(
      '',
      task(1, 'Work 2d', '<Duration>PT16H0M0S</Duration><DurationFormat>7</DurationFormat>') +
        task(2, 'Elapsed 2d', '<Duration>PT48H0M0S</Duration><DurationFormat>8</DurationFormat>' +
          '<PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type>' +
          '<LinkLag>9600</LinkLag><LagFormat>7</LagFormat></PredecessorLink>') +
        task(3, 'SS link', '<Duration>PT8H0M0S</Duration>' +
          '<PredecessorLink><PredecessorUID>2</PredecessorUID><Type>3</Type>' +
          '<LinkLag>28800</LinkLag><LagFormat>8</LagFormat></PredecessorLink>') +
        task(4, 'Percent lag', '<Duration>PT8H0M0S</Duration>' +
          '<PredecessorLink><PredecessorUID>3</PredecessorUID>' +
          '<LinkLag>500</LinkLag><LagFormat>19</LagFormat></PredecessorLink>')
    )
  );
  const byName = new Map(schedule.steps.map((s) => [s.name, s]));
  assert.equal(byName.get('Work 2d').duration_days, 2); // 16 working hours, 8 h a day
  assert.equal(byName.get('Elapsed 2d').duration_days, 2); // 48 elapsed hours
  assert.equal(byName.get('Elapsed 2d').lag_days, 2); // 9600 tenths of a minute at 480 min/day
  assert.equal(byName.get('SS link').lag_days, 2); // 28800 tenths, elapsed
  assert.equal(byName.get('SS link').links?.[0]?.type, 'SS');
  assert.equal(byName.get('Percent lag').lag_days, 0);
  assert.equal(warnings.percentLags, 1);
  assert.equal(warnings.nonFinishToStartLinks, 0);
  // Every task says it starts on 2 March, but the links put the last three later.
  assert.deepEqual(warnings.movedTasks, ['Elapsed 2d', 'SS link', 'Percent lag']);

  // A project with 10-hour working days.
  const tenHours = parseMsProjectXmlDetailed(
    xml('<MinutesPerDay>600</MinutesPerDay>', task(1, 'Work 2d', '<Duration>PT20H0M0S</Duration>'))
  );
  assert.equal(tenHours.schedule.steps[0].duration_days, 2);
  assert.ok(Object.values(tenHours.warnings).flat().every((n) => n === 0));

  // Files written before elapsed days (8 h days, LagFormat 7) still read the same.
  const legacy = parseMsProjectXml(
    xml(
      '<MinutesPerDay>480</MinutesPerDay>',
      task(1, 'A', '<Duration>PT24H0M0S</Duration>') +
        task(2, 'B', '<Duration>PT16H0M0S</Duration><PredecessorLink><PredecessorUID>1</PredecessorUID>' +
          '<Type>1</Type><LagFormat>7</LagFormat><LinkLag>-9600</LinkLag></PredecessorLink>')
    )
  );
  assert.equal(legacy.steps[0].duration_days, 3);
  assert.equal(legacy.steps[1].duration_days, 2);
  assert.equal(legacy.steps[1].lag_days, -2);
});

await test('MS Project import names the linked tasks whose start date it could not keep', () => {
  const task = (uid, name, start, duration, inner = '') =>
    `<Task><UID>${uid}</UID><ID>${uid}</ID><Name>${name}</Name><OutlineLevel>1</OutlineLevel><Summary>0</Summary>` +
    `<Start>${start}</Start><Duration>${duration}</Duration><DurationFormat>7</DurationFormat>${inner}</Task>`;
  const after = (uid) => `<PredecessorLink><PredecessorUID>${uid}</PredecessorUID><Type>1</Type></PredecessorLink>`;
  const { schedule, warnings } = parseMsProjectXmlDetailed(
    '<Project xmlns="http://schemas.microsoft.com/project"><Name>Obra</Name><StartDate>2026-01-05T08:00:00</StartDate>' +
      '<CalendarUID>1</CalendarUID><Calendars><Calendar><UID>1</UID><IsBaseCalendar>1</IsBaseCalendar><WeekDays>' +
      '<WeekDay><DayType>1</DayType><DayWorking>0</DayWorking></WeekDay><WeekDay><DayType>7</DayType><DayWorking>0</DayWorking></WeekDay>' +
      '</WeekDays></Calendar></Calendars><Tasks>' +
      task(1, 'A', '2026-01-05T08:00:00', 'PT40H0M0S') +
      task(2, 'Follows A', '2026-01-12T08:00:00', 'PT8H0M0S', after(1)) +
      // MS Project puts a milestone at the end of the last day, not at the start of the next one.
      task(3, 'A done', '2026-01-09T17:00:00', 'PT0H0M0S', '<Milestone>1</Milestone>' + after(1)) +
      // Start no earlier than 2 March.
      task(4, 'Constrained', '2026-03-02T08:00:00', 'PT8H0M0S',
        '<ConstraintType>4</ConstraintType><ConstraintDate>2026-03-02T08:00:00</ConstraintDate>' + after(1)) +
      // Neither its link nor a constraint explains this date.
      task(5, 'Moved', '2026-04-01T08:00:00', 'PT8H0M0S', after(1)) +
      '</Tasks></Project>'
  );
  assert.equal(schedule.steps[1].start_date, '2026-01-12');
  assert.equal(schedule.steps[3].start_date, '2026-03-02', 'the constraint is imported');
  assert.deepEqual(warnings.movedTasks, ['Moved']);
  assert.deepEqual(parseMsProjectXmlDetailed(exportMsProjectXml(schedule)).warnings.movedTasks, [], 'own files keep their dates');
});

await test('MS Project import names the tasks under way whose finish the status date moves', () => {
  const read = (status) =>
    parseMsProjectXmlDetailed(
      `<Project><Name>P</Name><StatusDate>${status}T17:00:00</StatusDate><Tasks><Task><UID>1</UID><Name>Half done</Name>` +
        '<OutlineLevel>1</OutlineLevel><Summary>0</Summary><Start>2026-03-02T08:00:00</Start><Finish>2026-03-11T17:00:00</Finish>' +
        '<Duration>PT80H0M0S</Duration><DurationFormat>7</DurationFormat><PercentComplete>50</PercentComplete>' +
        '<ActualStart>2026-03-02T08:00:00</ActualStart></Task></Tasks></Project>'
    );
  const late = read('2026-03-20');
  assert.equal(late.schedule.steps[0].end_date, '2026-03-26');
  assert.deepEqual(late.warnings.movedTasks, ['Half done']);
  assert.deepEqual(read('2026-03-06').warnings.movedTasks, [], 'on schedule');
  assert.deepEqual(parseMsProjectXmlDetailed(exportMsProjectXml(late.schedule)).warnings.movedTasks, [], 'own files keep their dates');
});

await test('4D element state follows its steps in time order (build then demolish, demolish then rebuild)', () => {
  const step = (id, kind, start, days) => ({
    id, name: id, phase: 'F', kind, duration_days: days, start_date: start,
    end_date: addDaysIso(start, days), depends_on: [], lag_days: 0, ifc_guids: []
  });
  const schedule = {
    version: 1,
    project_name: 'Ciclo',
    start_date: '2026-01-01',
    steps: [
      step('build', 'construct', '2026-02-01', 10),
      step('demo', 'demolish', '2026-04-01', 5),
      step('old-demo', 'demolish', '2026-01-10', 5),
      step('rebuild', 'construct', '2026-03-01', 10)
    ]
  };
  // Element 1: built in February, demolished in April. Element 2: demolished in January, rebuilt in March.
  const matches = {
    build: { m: [1] },
    demo: { m: [1] },
    'old-demo': { m: [2] },
    rebuild: { m: [2] }
  };
  const at = (date) => {
    const snap = build4dVisualSnapshot(schedule, date, matches, ['m']);
    const e = snap.displayByModel.get('m').entries;
    return [e.get(1), e.get(2), snap.presentMatches.m ?? []];
  };
  // 1 Jan: 1 not built yet (was shown as completed before), 2 still standing.
  assert.deepEqual(at('2026-01-01'), ['ghost', 'visible', [2]]);
  // 20 Jan: 2 demolished.
  assert.deepEqual(at('2026-01-20'), ['ghost', 'hidden', []]);
  // 15 Feb: 1 built; 2 waiting to be rebuilt.
  assert.deepEqual(at('2026-02-15'), ['visible', 'hidden', [1]]);
  // 20 Mar: 2 rebuilt (was hidden for good before).
  assert.deepEqual(at('2026-03-20'), ['visible', 'visible', [1, 2]]);
  // 10 Apr: 1 demolished.
  assert.deepEqual(at('2026-04-10'), ['hidden', 'visible', [2]]);
});

await test('4D clash filter keeps unscheduled elements when the 4D view shows them', () => {
  const schedule = {
    version: 1,
    project_name: 'Filtro',
    start_date: '2026-01-01',
    steps: [
      { id: 's1', name: 's1', phase: 'F', kind: 'construct', duration_days: 5, start_date: '2026-01-01',
        end_date: '2026-01-06', depends_on: [], lag_days: 0, ifc_guids: [] },
      { id: 's2', name: 's2', phase: 'F', kind: 'construct', duration_days: 5, start_date: '2026-03-01',
        end_date: '2026-03-06', depends_on: [], lag_days: 0, ifc_guids: [] }
    ]
  };
  const matches = { s1: { m: [10] }, s2: { m: [20] } };
  const snap = build4dVisualSnapshot(schedule, '2026-02-01', matches, ['m']);
  const all = () => [10, 20, 30, 40];
  // 10 built, 20 pending, 30 and 40 in no step (terrain, existing buildings).
  assert.deepEqual(
    filterClashSetsBy4d([{ modelId: 'm', expressIds: [] }], snap, { keepUnscheduled: true, allElementIds: all }),
    [{ modelId: 'm', expressIds: [10, 30, 40] }]
  );
  assert.deepEqual(
    filterClashSetsBy4d([{ modelId: 'm', expressIds: [] }], snap, { keepUnscheduled: false, allElementIds: all }),
    [{ modelId: 'm', expressIds: [10] }]
  );
  assert.deepEqual(
    filterClashSetsBy4d([{ modelId: 'm', expressIds: [20, 30] }], snap, { keepUnscheduled: true, allElementIds: all }),
    [{ modelId: 'm', expressIds: [30] }]
  );
  assert.equal(stepMatchesAreEmpty({}), true);
  assert.equal(stepMatchesAreEmpty({ s1: {}, s2: { m: [] } }), true, 'per-step empty maps are still unresolved');
  assert.equal(stepMatchesAreEmpty(matches), false);
});

await test('MS Project milestones stay zero days and repeated WBS codes keep every task', () => {
  const xml =
    '<?xml version="1.0"?><Project xmlns="http://schemas.microsoft.com/project"><Name>Hitos</Name>' +
    '<StartDate>2026-03-02T08:00:00</StartDate><Tasks>' +
    '<Task><UID>1</UID><ID>1</ID><Name>Hito</Name><WBS>1</WBS><OutlineLevel>1</OutlineLevel><Summary>0</Summary>' +
    '<Start>2026-03-02T08:00:00</Start><Finish>2026-03-02T08:00:00</Finish><Duration>PT0H0M0S</Duration>' +
    '<DurationFormat>7</DurationFormat><Milestone>1</Milestone></Task>' +
    '<Task><UID>2</UID><ID>2</ID><Name>Tarea A</Name><WBS>2</WBS><OutlineLevel>1</OutlineLevel><Summary>0</Summary>' +
    '<Start>2026-03-02T08:00:00</Start><Duration>PT16H0M0S</Duration>' +
    '<PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type></PredecessorLink></Task>' +
    '<Task><UID>3</UID><ID>3</ID><Name>Tarea B</Name><WBS>2</WBS><OutlineLevel>1</OutlineLevel><Summary>0</Summary>' +
    '<Start>2026-03-02T08:00:00</Start><Duration>PT8H0M0S</Duration>' +
    '<PredecessorLink><PredecessorUID>2</PredecessorUID><Type>1</Type></PredecessorLink></Task>' +
    '<Task><UID>4</UID><ID>4</ID><Name>Hito elapsed</Name><WBS>4</WBS><OutlineLevel>1</OutlineLevel><Summary>0</Summary>' +
    '<Start>2026-03-02T08:00:00</Start><Duration>PT0H0M0S</Duration><DurationFormat>8</DurationFormat></Task>' +
    '</Tasks></Project>';
  const { schedule } = parseMsProjectXmlDetailed(xml);
  assert.equal(schedule.steps.length, 4);
  const byName = new Map(schedule.steps.map((s) => [s.name, s]));
  assert.equal(byName.get('Hito').duration_days, 0);
  assert.equal(byName.get('Hito').end_date, byName.get('Hito').start_date);
  assert.equal(byName.get('Hito elapsed').duration_days, 0);
  const ids = schedule.steps.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, `step ids must be unique: ${ids}`);
  // B follows A (not itself) and A follows the milestone.
  assert.equal(byName.get('Tarea A').start_date, '2026-03-02');
  assert.equal(byName.get('Tarea B').start_date, byName.get('Tarea A').end_date);
  assert.deepEqual(byName.get('Tarea B').depends_on, [byName.get('Tarea A').id]);
  // Round trip keeps the milestone.
  const back = parseMsProjectXmlDetailed(exportMsProjectXml(schedule)).schedule;
  assert.equal(back.steps.find((s) => s.name === 'Hito').duration_days, 0);
  // Duplicate ids given directly to the engine are kept apart, not merged.
  const dup = resolveScheduleDates({
    version: 1, project_name: 'D', start_date: '2026-01-01',
    steps: [
      { id: 'x', name: 'one', phase: 'F', kind: 'construct', duration_days: 1, start_date: '2026-01-01', end_date: '', depends_on: [], lag_days: 0, ifc_guids: [] },
      { id: 'x', name: 'two', phase: 'F', kind: 'construct', duration_days: 3, start_date: '2026-02-01', end_date: '', depends_on: [], lag_days: 0, ifc_guids: [] }
    ]
  }).schedule;
  assert.deepEqual(dup.steps.map((s) => [s.id, s.start_date]), [['x', '2026-01-01'], ['x~2', '2026-02-01']]);
});

await test('schedule4dStore & P1 IndexedDB sessionSync persist, hydrate, sanitize, and reset schedule state', async () => {
  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);

  // Sanitizer rejects invalid shapes cleanly
  assert.equal(sanitizeSchedule4dPayload(null), null);
  assert.equal(sanitizeSchedule4dPayload({ schedule: 'bad', activeDate: 'not-a-date' }), null);

  const s1 = createSchedule4dStore();
  const stores1 = {
    views: createViewsStore(),
    bcf: createBcfStore(),
    clash: createClashStore(),
    workspace: createWorkspaceStore(),
    schedule4d: s1
  };
  const stop1 = startSessionSync(persistence, stores1, 5);
  await new Promise((r) => setTimeout(r, 20));

  s1.setSchedule(makeSampleSchedule(), { enable: true });
  s1.setActiveDate('2026-03-19');
  s1.setGhostPending(false);
  s1.setColorCompletedOriginal(true);
  s1.setUnscheduledMode('hide');
  assert.equal(s1.getState().enabled, true);
  assert.equal(s1.getState().ghostPending, false);
  assert.equal(s1.getState().colorCompletedOriginal, true);
  assert.equal(s1.getState().unscheduledMode, 'hide');
  stop1();
  await new Promise((r) => setTimeout(r, 20));

  // Hydrate into fresh stores
  const s2 = createSchedule4dStore();
  const stores2 = {
    views: createViewsStore(),
    bcf: createBcfStore(),
    clash: createClashStore(),
    workspace: createWorkspaceStore(),
    schedule4d: s2
  };
  const stop2 = startSessionSync(persistence, stores2, 5);
  await new Promise((r) => setTimeout(r, 30));

  assert.ok(s2.getState().schedule !== null);
  assert.equal(s2.getState().schedule.project_name, 'Obra Demo 4D');
  assert.equal(s2.getState().schedule.steps.length, 4);
  assert.equal(s2.getState().activeDate, '2026-03-19');

  await clearSessionAndReset(persistence, stores2);
  assert.equal(s2.getState().schedule, null);
  assert.equal(s2.getState().enabled, false);
  stop2();
});

console.log(`ALL S4D TESTS PASSED (${passed})`);
