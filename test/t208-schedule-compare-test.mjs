// G5: Schedule version comparison (compareSchedules, compareWithBaseline) & panel CSS token audit.
// Run: node --experimental-strip-types test/t208-schedule-compare-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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

const { compareSchedules, compareWithBaseline } = await import(
  '../src/domain/schedule4d/scheduleCompare.ts'
);
const { makeBaseline, trackingSummary } = await import('../src/domain/schedule4d/tracking.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { contrastRatio, parseCssColor, parseCssTokens, resolveTokenValue } = await import(
  '../src/ui/styles/contrast.ts'
);

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

const step = (id, days, extra = {}) => ({
  id,
  name: id,
  phase: 'P',
  kind: 'construct',
  duration_days: days,
  start_date: '2026-01-05',
  end_date: '2026-01-05',
  depends_on: [],
  lag_days: 0,
  ifc_guids: [],
  ...extra
});

const fs = (pred_id, lag_days = 0) => ({ pred_id, type: 'FS', lag_days });

const scheduleOf = (steps, extra = {}) => ({
  version: '1.0',
  project_name: 'Compare Test',
  start_date: '2026-01-05',
  steps,
  ...extra
});

await test('identical schedules and reordered links/GUIDs/classes produce zero changes', () => {
  const before = scheduleOf([
    step('A', 5, { ifc_guids: ['g1', 'g2'], ifc_classes: ['IfcWall', 'IfcSlab'] }),
    step('B', 4, { depends_on: ['A'], lag_days: 2 }),
    step('C', 3, {
      links: [fs('A', 1), { pred_id: 'B', type: 'SS', lag_days: 0 }]
    })
  ]);
  const after = scheduleOf([
    step('A', 5, { ifc_guids: ['g2', 'g1', 'g2'], ifc_classes: ['IfcSlab', 'IfcWall'] }),
    step('B', 4, { links: [fs('A', 2)] }),
    step('C', 3, {
      links: [{ pred_id: 'B', type: 'SS', lag_days: 0 }, fs('A', 1)]
    })
  ]);

  const res = compareSchedules(before, after);
  assert.deepEqual(res, { changes: [], unchanged: 3, projectFinishDeltaDays: 0 });
});

await test('empty schedules handle all-added, all-removed, and both-empty cleanly', () => {
  assert.deepEqual(compareSchedules(scheduleOf([]), scheduleOf([])), {
    changes: [],
    unchanged: 0,
    projectFinishDeltaDays: 0
  });

  const one = scheduleOf([step('A', 5, { name: 'Footing' })]);
  assert.deepEqual(compareSchedules(scheduleOf([]), one), {
    changes: [{ stepId: 'A', name: 'Footing', status: 'added', fields: [] }],
    unchanged: 0,
    projectFinishDeltaDays: 0
  });
  assert.deepEqual(compareSchedules(one, scheduleOf([])), {
    changes: [{ stepId: 'A', name: 'Footing', status: 'removed', fields: [] }],
    unchanged: 0,
    projectFinishDeltaDays: 0
  });
});

await test('preserves newer plan order with removed tasks at the end', () => {
  const before = scheduleOf([
    step('R1', 3, { name: 'Old One' }),
    step('KEEP', 5, { name: 'Keep' }),
    step('MOD', 4, { name: 'Before Mod' }),
    step('R2', 2, { name: 'Old Two' })
  ]);
  const after = scheduleOf([
    step('NEW1', 2, { name: 'New One' }),
    step('MOD', 6, { name: 'After Mod' }),
    step('KEEP', 5, { name: 'Keep' }),
    step('NEW2', 1, { name: 'New Two' })
  ]);

  const res = compareSchedules(before, after);
  assert.equal(res.unchanged, 1);
  assert.deepEqual(
    res.changes.map((c) => [c.stepId, c.status, c.name]),
    [
      ['NEW1', 'added', 'New One'],
      ['MOD', 'changed', 'After Mod'],
      ['NEW2', 'added', 'New Two'],
      ['R1', 'removed', 'Old One'],
      ['R2', 'removed', 'Old Two']
    ]
  );
  assert.deepEqual(res.changes[1].fields, ['name', 'finish', 'duration']);
  assert.equal(res.changes[1].finishDeltaDays, 2);
  assert.equal(res.changes[1].durationDeltaDays, 2);
  assert.equal(res.changes[1].startDeltaDays, undefined);
});

await test('detects every StepChangeField accurately', () => {
  const base = scheduleOf([
    step('T1', 5, {
      name: 'Walls',
      phase: 'Structure / L1',
      links: [],
      constraint: { type: 'SNET', date: '2026-01-05' },
      deadline: '2026-01-20',
      percent_complete: 10,
      ifc_guids: ['G1']
    }),
    step('T2', 4, {
      links: [fs('T1')],
      selection_set_id: 'set-a',
      pset_filter: { pset: 'Pset_WallCommon', property: 'LoadBearing', value: 'true' },
      ifc_classes: ['IfcWall'],
      storey: 'Level 1'
    })
  ]);

  const modified = scheduleOf([
    step('T1', 7, {
      name: 'Core Walls',
      phase: 'Structure / L2',
      start_date: '2026-01-08',
      constraint: { type: 'MSO', date: '2026-01-08' },
      deadline: '2026-01-25',
      percent_complete: 40,
      ifc_guids: ['G1', 'G2']
    }),
    step('T2', 4, {
      links: [fs('T1', 2)],
      selection_set_id: 'set-b',
      pset_filter: { pset: 'Pset_WallCommon', property: 'LoadBearing', value: 'false' },
      ifc_classes: ['IfcColumn'],
      storey: 'Level 2'
    })
  ]);

  const res = compareSchedules(base, modified);
  assert.equal(res.unchanged, 0);
  const t1 = res.changes.find((c) => c.stepId === 'T1');
  const t2 = res.changes.find((c) => c.stepId === 'T2');
  assert.deepEqual(t1.fields, [
    'name',
    'phase',
    'start',
    'finish',
    'duration',
    'constraint',
    'deadline',
    'percent',
    'elements'
  ]);
  assert.equal(t1.startDeltaDays, 3);
  assert.equal(t1.finishDeltaDays, 5);
  assert.equal(t1.durationDeltaDays, 2);

  assert.deepEqual(t2.fields, ['start', 'finish', 'links', 'elements']);
  assert.equal(t2.startDeltaDays, 7);
  assert.equal(t2.finishDeltaDays, 7);
  assert.equal(t2.durationDeltaDays, undefined);
  assert.equal(res.projectFinishDeltaDays, 7);
});

await test('resolves schedules before comparing and propagates dependency ripples', () => {
  // Stale start_date/end_date on B in raw inputs; resolveScheduleDates must compute real dates.
  const before = scheduleOf([
    step('A', 5, { start_date: '2026-01-05', end_date: '2026-01-05' }),
    step('B', 4, { start_date: '2026-01-05', end_date: '2026-01-05', links: [fs('A')] })
  ]);
  const after = scheduleOf([
    step('A', 3, { start_date: '2026-01-05', end_date: '2026-01-05' }),
    step('B', 4, { start_date: '2026-01-05', end_date: '2026-01-05', links: [fs('A')] })
  ]);

  const res = compareSchedules(before, after);
  assert.equal(res.projectFinishDeltaDays, -2);
  const b = res.changes.find((c) => c.stepId === 'B');
  assert.deepEqual(b.fields, ['start', 'finish']);
  assert.equal(b.startDeltaDays, -2);
  assert.equal(b.finishDeltaDays, -2);
});

await test('counts deltas in the newer plan working-day calendar including holidays', () => {
  // 2026-01-05 is Monday; 2026-01-06 (Tue) is a holiday.
  const workCal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };
  const before = scheduleOf(
    [
      step('A', 3, { start_date: '2026-01-05' }), // Mon 5, Wed 7, Thu 8 -> end 2026-01-09
      step('B', 2, { links: [fs('A')] }) // Fri 9, Mon 12 -> end 2026-01-13
    ],
    { calendar: workCal }
  );
  const after = scheduleOf(
    [
      step('A', 5, { start_date: '2026-01-05' }), // +2 workdays: Fri 9, Mon 12 -> end 2026-01-13
      step('B', 2, { links: [fs('A')] }) // Tue 13, Wed 14 -> end 2026-01-15
    ],
    { calendar: workCal }
  );

  const res = compareSchedules(before, after);
  const a = res.changes.find((c) => c.stepId === 'A');
  const b = res.changes.find((c) => c.stepId === 'B');
  // Calendar difference between Jan 9 and Jan 13 is 4 calendar days, but only 2 working days!
  assert.equal(a.finishDeltaDays, 2);
  assert.equal(a.durationDeltaDays, 2);
  assert.equal(b.startDeltaDays, 2);
  assert.equal(b.finishDeltaDays, 2);
  assert.equal(res.projectFinishDeltaDays, 2);
});

await test('milestones report shifts accurately without off-by-one errors', () => {
  const before = scheduleOf([
    step('A', 5, { start_date: '2026-01-05' }),
    step('M', 0, { links: [fs('A')] })
  ]);
  const after = scheduleOf([
    step('A', 8, { start_date: '2026-01-05' }),
    step('M', 0, { links: [fs('A')] })
  ]);

  const res = compareSchedules(before, after);
  const m = res.changes.find((c) => c.stepId === 'M');
  assert.deepEqual(m.fields, ['start', 'finish']);
  assert.equal(m.startDeltaDays, 3);
  assert.equal(m.finishDeltaDays, 3);
  assert.equal(m.durationDeltaDays, undefined);
  assert.equal(res.projectFinishDeltaDays, 3);
});

await test('compareWithBaseline compares only dates/durations plus added/removed and matches trackingSummary', () => {
  const workCal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };
  const initial = scheduleOf(
    [
      step('A', 4, { name: 'Excavation', phase: 'Site' }),
      step('B', 3, { name: 'Footing', links: [fs('A')] }),
      step('GONE', 2, { name: 'Temporary Fence', links: [fs('A')] })
    ],
    { calendar: workCal }
  );
  const baseline = makeBaseline(initial, '2026-01-01');

  // Unchanged schedule has zero changes against its own baseline.
  assert.deepEqual(compareWithBaseline(baseline, initial), {
    changes: [],
    unchanged: 3,
    projectFinishDeltaDays: 0
  });

  // Changing non-baseline metadata on A while shifting B, removing GONE, and adding NEW.
  const current = scheduleOf(
    [
      step('A', 4, {
        name: 'Deep Excavation',
        phase: 'Earthworks',
        percent_complete: 50,
        deadline: '2026-01-30',
        ifc_guids: ['NEW-GUID']
      }),
      step('B', 5, { name: 'Footing', links: [fs('A')] }),
      step('NEW', 2, { name: 'Backfill', links: [fs('B')] })
    ],
    { calendar: workCal, baseline }
  );

  const cmp = compareWithBaseline(baseline, current);
  assert.equal(cmp.unchanged, 1, 'A has identical dates and duration so baseline comparison treats it as unchanged');
  assert.deepEqual(
    cmp.changes.map((c) => [c.stepId, c.status, c.name, c.fields]),
    [
      ['B', 'changed', 'Footing', ['finish', 'duration']],
      ['NEW', 'added', 'Backfill', []],
      ['GONE', 'removed', 'GONE', []]
    ]
  );
  assert.equal(cmp.changes[0].finishDeltaDays, 2);
  assert.equal(cmp.changes[0].durationDeltaDays, 2);

  const resolvedCurrent = resolveScheduleDates(current).schedule;
  const summary = trackingSummary(resolvedCurrent);
  assert.equal(cmp.projectFinishDeltaDays, summary.varianceDays);
});

await test('ScheduleComparePanel.module.css uses only tokens.css colours with WCAG AA text contrast', () => {
  const css = readFileSync(
    path.join(REPO, 'src/ui/components/gantt/ScheduleComparePanel.module.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = parseCssTokens(readFileSync(path.join(REPO, 'src/ui/styles/tokens.css'), 'utf8'));
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, 'no literal colours');
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) {
    assert.ok(name in tokens, `${name} is not a token`);
  }
  const color = (name) => parseCssColor(resolveTokenValue(tokens, name));
  const solid = ['--surface-base', '--surface-rail', '--surface-panel', '--surface-elevated', '--surface-hover'];
  for (const [, name] of css.matchAll(/(?:^|[;{\s])color:\s*var\((--[\w-]+)\)/g)) {
    for (const bg of solid) {
      assert.ok(contrastRatio(color(name), color(bg)) >= 4.5, `${name} on ${bg}`);
    }
  }
});

console.log(`t208-schedule-compare-test: ${passed} passed`);
