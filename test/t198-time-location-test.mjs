// G4: Time-location chart domain logic, conflict detection, and CSS token audit.
// Run: node --experimental-strip-types test/t198-time-location-test.mjs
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

const { buildTimeLocation, findStationConflicts } = await import(
  '../src/domain/schedule4d/timeLocation.ts'
);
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
  phase: 'Eje 1',
  kind: 'construct',
  duration_days: days,
  start_date: '2026-01-05',
  end_date: '2026-01-05',
  depends_on: [],
  lag_days: 0,
  ifc_guids: [],
  ...extra
});

const pairs = (items, distance) => findStationConflicts(items, distance).map(({ a, b }) => ({ a, b }));
const fs = (pred_id) => ({ pred_id, type: 'FS', lag_days: 0 });

const scheduleOf = (steps, extra = {}) => ({
  version: '1.0',
  project_name: 'Corridor',
  start_date: '2026-01-05',
  steps,
  ...extra
});

await test('empty schedule and missing stations return empty results', () => {
  assert.deepEqual(buildTimeLocation(scheduleOf([]), {}), []);
  assert.deepEqual(findStationConflicts([]), []);

  const s = scheduleOf([step('A', 5), step('B', 5, { links: [fs('A')] })]);
  assert.deepEqual(buildTimeLocation(s, {}), []);
  assert.deepEqual(buildTimeLocation(s, { A: { from: NaN, to: 100 } }), []);
});

await test('buildTimeLocation resolves dates, working calendar holidays, progress and criticality', () => {
  // Mon 2026-01-05, Tue 2026-01-06 holiday.
  const cal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };
  const s = scheduleOf(
    [
      // A started Jan 5, 50% of 4 workdays -> 2 days remaining after status_date Jan 8 -> Fri 9, Mon 12 (end 13)
      step('A', 4, { name: 'Explanada', color: '#0099cc', actual_start: '2026-01-05', percent_complete: 50 }),
      step('B', 3, { name: 'Firme', links: [fs('A')] }),
      step('SIDE', 2, { name: 'Drenaje', start_date: '2026-01-05' }),
      step('M', 0, { name: 'Hito', links: [fs('B')] })
    ],
    { calendar: cal, status_date: '2026-01-08' }
  );

  const items = buildTimeLocation(s, {
    A: { from: 0, to: 500 },
    B: { from: 500, to: 1000 },
    SIDE: { from: 0, to: 200 },
    M: { from: 1000, to: 1000 }
  });

  assert.equal(items.length, 4);
  assert.deepEqual(items[0], {
    stepId: 'A',
    name: 'Explanada',
    color: '#0099cc',
    critical: true,
    fromStation: 0,
    toStation: 500,
    start_date: '2026-01-05',
    end_date: '2026-01-13'
  });
  assert.equal(items[1].critical, true);
  assert.equal(items[2].critical, false);
  assert.equal(items[3].start_date, items[3].end_date, 'milestone has zero duration');
});

await test('findStationConflicts ignores boundary touches and milestones, detects real overlaps including reversed direction', () => {
  const items = [
    // A: PK 0..500, Jan 5..9 (exclusive Jan 10)
    { stepId: 'A', name: 'A', critical: true, fromStation: 0, toStation: 500, start_date: '2026-01-05', end_date: '2026-01-10' },
    // B: touches A on station boundary (500..1000) during same dates -> NOT a conflict
    { stepId: 'B', name: 'B', critical: false, fromStation: 500, toStation: 1000, start_date: '2026-01-05', end_date: '2026-01-10' },
    // C: same station as A (0..500), touches A on date boundary (starts Jan 10) -> NOT a conflict
    { stepId: 'C', name: 'C', critical: true, fromStation: 0, toStation: 500, start_date: '2026-01-10', end_date: '2026-01-15' },
    // D: reversed progression PK 400..200 during Jan 8..11 -> overlaps BOTH A (Jan 8-9, PK 200..400) AND C (Jan 10-11, PK 200..400)
    { stepId: 'D', name: 'D', critical: false, fromStation: 400, toStation: 200, start_date: '2026-01-08', end_date: '2026-01-12' },
    // M: milestone inside A's PK and dates -> zero duration, NOT a conflict
    { stepId: 'M', name: 'M', critical: false, fromStation: 250, toStation: 250, start_date: '2026-01-07', end_date: '2026-01-07' }
  ];

  assert.deepEqual(pairs(items), [
    { a: 'A', b: 'D' },
    { a: 'C', b: 'D' }
  ]);
});

await test('point stations (same pier) conflict when dates overlap and dependency cycles resolve safely', () => {
  // Independent tasks on the same pier (PK 300) overlapping in dates conflict.
  const samePier = scheduleOf([
    step('P1', 5, { start_date: '2026-01-05' }),
    step('P2', 5, { start_date: '2026-01-07' })
  ]);
  const pierItems = buildTimeLocation(samePier, {
    P1: { from: 300, to: 300 },
    P2: { from: 300, to: 300 }
  });
  assert.deepEqual(pairs(pierItems), [{ a: 'P1', b: 'P2' }]);

  // Dependency cycle with SS links resolves safely without infinite loops and detects overlap.
  const cyc = scheduleOf([
    step('C1', 5, { start_date: '2026-01-05', links: [{ pred_id: 'C2', type: 'SS', lag_days: 0 }] }),
    step('C2', 5, { start_date: '2026-01-05', links: [{ pred_id: 'C1', type: 'SS', lag_days: 0 }] })
  ]);
  const cycItems = buildTimeLocation(cyc, {
    C1: { from: 300, to: 300 },
    C2: { from: 300, to: 300 }
  });
  assert.equal(cycItems.length, 2);
  assert.deepEqual(pairs(cycItems), [{ a: 'C1', b: 'C2' }]);
});

const crew = (stepId, start_date, end_date, fromStation = 0, toStation = 1000, extra = {}) => ({
  stepId, name: stepId, critical: false, fromStation, toStation, start_date, end_date, ...extra
});

await test('crews that follow each other do not conflict, unless one catches up or comes too near', () => {
  // 20 days each, a week apart: 350 m between one and the next.
  const train = [
    crew('excavation', '2026-01-05', '2026-01-25'),
    crew('base', '2026-01-12', '2026-02-01'),
    crew('asphalt', '2026-01-19', '2026-02-08')
  ];
  assert.deepEqual(pairs(train), []);
  assert.deepEqual(pairs(train, 350), [], 'exactly the distance');
  assert.deepEqual(pairs(train, 351), [{ a: 'excavation', b: 'base' }, { a: 'base', b: 'asphalt' }]);

  // Leaves 5 days later at double speed: both at 500 m on day 10.
  const [catchUp] = findStationConflicts([crew('slow', '2026-01-05', '2026-01-25'), crew('fast', '2026-01-10', '2026-01-20')]);
  const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-3, `${x} ${y}`);
  near(catchUp.zone.fromStation, 500);
  near(catchUp.zone.toStation, 500);
  near(catchUp.zone.fromDay, Date.UTC(2026, 0, 15) / 864e5);
  // With 100 m between them: from 2 days before to 2 days after, 50 m/day nearer each day.
  const [close] = findStationConflicts([crew('slow', '2026-01-05', '2026-01-25'), crew('fast', '2026-01-10', '2026-01-20')], 100);
  near(close.zone.toDay - close.zone.fromDay, 4);
});

await test('direction and fixed works count, and survive the JSON file and the resolver', async () => {
  const { parseScheduleJson, serializeScheduleJson } = await import('../src/domain/schedule4d/exchange.ts');
  const { isValidConstructionSchedule } = await import('../src/domain/schedule4d/types.ts');
  const plan = scheduleOf(
    [step('A', 20), step('B', 20, { start_date: '2026-01-12', station_advance: 'backward' }), step('F', 3, { start_date: '2026-01-06', station_advance: 'fixed' })],
    { crew_distance_m: 25 }
  );
  assert.ok(isValidConstructionSchedule(plan));
  assert.ok(!isValidConstructionSchedule({ ...plan, crew_distance_m: -1 }));
  const again = parseScheduleJson(serializeScheduleJson(parseScheduleJson(JSON.stringify(plan))));
  assert.equal(again.crew_distance_m, 25);
  assert.deepEqual(again.steps.map((s) => s.station_advance), [undefined, 'backward', 'fixed']);
  const items = buildTimeLocation(again, { A: { from: 0, to: 1000 }, B: { from: 0, to: 1000 }, F: { from: 800, to: 820 } });
  assert.deepEqual([items[1].fromStation, items[1].toStation, items[2].fixed], [1000, 0, true]);
  // They meet head on; and the fixed work holds its stretch from its first day, before A arrives.
  assert.deepEqual(pairs(items), [{ a: 'A', b: 'B' }, { a: 'A', b: 'F' }]);
});

await test('TimeLocationChart.module.css uses only tokens.css colours with WCAG AA text contrast', () => {
  const css = readFileSync(
    path.join(REPO, 'src/ui/components/gantt/TimeLocationChart.module.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = parseCssTokens(readFileSync(path.join(REPO, 'src/ui/styles/tokens.css'), 'utf8'));
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, 'no literal colours');
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) {
    assert.ok(name in tokens, `${name} is not a token`);
  }
  const color = (name) => parseCssColor(resolveTokenValue(tokens, name));
  const solid = ['--surface-canvas', '--surface-base', '--surface-rail', '--surface-panel', '--surface-elevated', '--surface-hover'];
  for (const [, name] of css.matchAll(/(?:^|[;{\s])color:\s*var\((--[\w-]+)\)/g)) {
    for (const bg of solid) {
      assert.ok(contrastRatio(color(name), color(bg)) >= 4.5, `${name} on ${bg}`);
    }
  }
});

console.log(`t198-time-location-test: ${passed} passed`);
