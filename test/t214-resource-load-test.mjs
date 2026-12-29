// G8: resource demand spans, per-task calendars, decimal tolerance, availability changes and overload parity.
// Run: node --experimental-strip-types test/t214-resource-load-test.mjs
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

const C = await import('../src/domain/schedule4d/calendar.ts');
const S = await import('../src/domain/schedule4d/schedule.ts');
const R = await import('../src/domain/schedule4d/resources.ts');
const L = await import('../src/domain/schedule4d/resourceLoad.ts');
const Contrast = await import('../src/ui/styles/contrast.ts');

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
  id,
  name: id,
  phase: 'P',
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

const monFri = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };
const calendars = [
  { id: 'SAT', name: 'Mon-Sat', mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] },
  { id: 'WE', name: 'Weekends', mode: 'workdays', workdays: [0, 6] },
  { id: 'ALL', name: 'All days', mode: 'calendar' }
];

const plan = (steps, resources = [], extra = {}) => ({
  version: '1.0',
  project_name: 'load-test',
  start_date: '2026-01-05',
  calendar: monFri,
  calendars,
  resources,
  steps,
  ...extra
});

test('returns empty array without resources and preserves plan.resources order including unused ones', () => {
  const noRes = S.resolveScheduleDates(plan([step('A', 3)]));
  assert.deepEqual(L.resourceLoads(noRes), []);

  const res = [
    { id: 'R2', name: 'Crane', kind: 'machine', units: 1 },
    { id: 'R1', name: 'Crew', kind: 'crew', units: 2 }
  ];
  const resolved = S.resolveScheduleDates(
    plan([step('A', 2, { assignments: [{ resource_id: 'R1', units: 1 }] })], res)
  );
  const loads = L.resourceLoads(resolved);
  assert.deepEqual(
    loads.map((l) => l.resourceId),
    ['R2', 'R1']
  );
  assert.deepEqual(loads[0], { resourceId: 'R2', spans: [], peak: 0, overloadedDays: 0 });
  assert.equal(loads[1].peak, 1);
  assert.equal(loads[1].overloadedDays, 0);
});

test('respects each task calendar, skips holidays/weekends with zero-demand spans, and keeps no gaps', () => {
  // Project calendar: Mon-Fri with holiday on Tue 2026-01-06.
  // A (project cal, 3 workdays from Mon 5): works Mon 5, Wed 7, Thu 8 (end_date Fri 9).
  // B (WE cal, 2 workdays from Sat 10): works Sat 10, Sun 11 (end_date Mon 12).
  // C (deleted cal -> project cal, 1 workday from Wed 7): works Wed 7.
  const resources = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }];
  const resolved = S.resolveScheduleDates(
    plan(
      [
        step('A', 3, { start_date: '2026-01-05', assignments: [{ resource_id: 'R1', units: 1 }] }),
        step('B', 2, { start_date: '2026-01-10', calendar_id: 'WE', assignments: [{ resource_id: 'R1', units: 1 }] }),
        step('C', 1, { start_date: '2026-01-07', calendar_id: 'gone', assignments: [{ resource_id: 'R1', units: 1 }] })
      ],
      resources
    )
  );
  const [load] = L.resourceLoads(resolved);
  assert.deepEqual(load.spans, [
    { from_date: '2026-01-05', to_date: '2026-01-06', demand: 1, available: 1, stepIds: ['A'] },
    { from_date: '2026-01-06', to_date: '2026-01-07', demand: 0, available: 1, stepIds: [] },
    { from_date: '2026-01-07', to_date: '2026-01-08', demand: 2, available: 1, stepIds: ['A', 'C'] },
    { from_date: '2026-01-08', to_date: '2026-01-09', demand: 1, available: 1, stepIds: ['A'] },
    { from_date: '2026-01-09', to_date: '2026-01-10', demand: 0, available: 1, stepIds: [] },
    { from_date: '2026-01-10', to_date: '2026-01-12', demand: 1, available: 1, stepIds: ['B'] }
  ]);
  assert.equal(load.peak, 2);
  assert.equal(load.overloadedDays, 1);
});

test('consecutive days with same demand but different tasks stay separate spans', () => {
  const resources = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 2 }];
  const resolved = S.resolveScheduleDates(
    plan(
      [
        step('A', 1, { start_date: '2026-01-07', assignments: [{ resource_id: 'R1', units: 1 }] }),
        step('B', 1, { start_date: '2026-01-08', assignments: [{ resource_id: 'R1', units: 1 }] })
      ],
      resources
    )
  );
  const [load] = L.resourceLoads(resolved);
  assert.deepEqual(load.spans, [
    { from_date: '2026-01-07', to_date: '2026-01-08', demand: 1, available: 2, stepIds: ['A'] },
    { from_date: '2026-01-08', to_date: '2026-01-09', demand: 1, available: 2, stepIds: ['B'] }
  ]);
});

test('ignores milestones and cyclic tasks, and sums assignments with production.crew_id', () => {
  const resources = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 2 }];
  const resolved = S.resolveScheduleDates(
    plan(
      [
        step('M', 0, { start_date: '2026-01-07', assignments: [{ resource_id: 'R1', units: 5 }] }),
        step('CYC1', 3, {
          start_date: '2026-01-07',
          links: [link('CYC2')],
          assignments: [{ resource_id: 'R1', units: 4 }]
        }),
        step('CYC2', 3, {
          start_date: '2026-01-07',
          links: [link('CYC1')],
          assignments: [{ resource_id: 'R1', units: 4 }]
        }),
        step('OK', 2, {
          start_date: '2026-01-07',
          assignments: [{ resource_id: 'R1', units: 0.5 }, { resource_id: 'deleted', units: 9 }],
          production: { measure: 'volume', rate_per_day: 10, crews: 1.5, crew_id: 'R1', quantity: 20 }
        })
      ],
      resources
    )
  );
  assert.deepEqual(resolved.cyclicStepIds.sort(), ['CYC1', 'CYC2']);
  const [load] = L.resourceLoads(resolved);
  assert.deepEqual(load.spans, [
    { from_date: '2026-01-07', to_date: '2026-01-09', demand: 2, available: 2, stepIds: ['OK'] }
  ]);
  assert.equal(load.peak, 2);
  assert.equal(load.overloadedDays, 0);
});

test('tolerates floating-point decimals (0.1 + 0.2 does not exceed 0.3)', () => {
  const resources = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 0.3 }];
  const exact = S.resolveScheduleDates(
    plan(
      [
        step('A', 2, { start_date: '2026-01-07', assignments: [{ resource_id: 'R1', units: 0.1 }] }),
        step('B', 2, { start_date: '2026-01-07', assignments: [{ resource_id: 'R1', units: 0.2 }] })
      ],
      resources
    )
  );
  const [loadOk] = L.resourceLoads(exact);
  assert.equal(loadOk.peak, 0.3);
  assert.equal(loadOk.overloadedDays, 0);

  const over = S.resolveScheduleDates(
    plan(
      [
        step('A', 2, { start_date: '2026-01-07', assignments: [{ resource_id: 'R1', units: 0.1 }] }),
        step('B', 2, { start_date: '2026-01-07', assignments: [{ resource_id: 'R1', units: 0.2 }] }),
        step('C', 2, { start_date: '2026-01-07', assignments: [{ resource_id: 'R1', units: 0.01 }] })
      ],
      resources
    )
  );
  const [loadOver] = L.resourceLoads(over);
  assert.equal(loadOver.peak, 0.31);
  assert.equal(loadOver.overloadedDays, 2);
});

test('handles availability changes (unsorted, duplicate dates, mid-task and mid-gap, zero capacity)', () => {
  const resources = [
    {
      id: 'R1',
      name: 'Crane',
      kind: 'machine',
      units: 2,
      availability: [
        { from_date: '2026-01-12', units: 0 },
        { from_date: '2026-01-09', units: 1 },
        { from_date: '2026-01-12', units: 3 } // duplicate date: last entry wins (matches unitsOn)
      ]
    }
  ];
  // ALL calendar: A works Jan 7..9 (end Jan 10), idle Jan 10..13, B works Jan 14 (end Jan 15).
  const resolved = S.resolveScheduleDates(
    plan(
      [
        step('A', 3, { start_date: '2026-01-07', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 2 }] }),
        step('B', 1, { start_date: '2026-01-14', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 4 }] })
      ],
      resources
    )
  );
  const [load] = L.resourceLoads(resolved);
  assert.deepEqual(load.spans, [
    { from_date: '2026-01-07', to_date: '2026-01-09', demand: 2, available: 2, stepIds: ['A'] },
    { from_date: '2026-01-09', to_date: '2026-01-10', demand: 2, available: 1, stepIds: ['A'] },
    { from_date: '2026-01-10', to_date: '2026-01-12', demand: 0, available: 1, stepIds: [] },
    { from_date: '2026-01-12', to_date: '2026-01-14', demand: 0, available: 3, stepIds: [] },
    { from_date: '2026-01-14', to_date: '2026-01-15', demand: 4, available: 3, stepIds: ['B'] }
  ]);
  assert.equal(load.peak, 4);
  assert.equal(load.overloadedDays, 2);

  // Zero capacity from start: any positive demand overloads.
  const zeroRes = [{ id: 'Z', name: 'Zero', kind: 'crew', units: 0 }];
  const zeroResolved = S.resolveScheduleDates(
    plan([step('A', 2, { start_date: '2026-01-07', calendar_id: 'ALL', assignments: [{ resource_id: 'Z', units: 0.5 }] })], zeroRes)
  );
  assert.equal(L.resourceLoads(zeroResolved)[0].overloadedDays, 2);
});

test('handles multi-year idle gaps without per-day blowup', () => {
  const resources = [
    {
      id: 'R1',
      name: 'Crew',
      kind: 'crew',
      units: 1,
      availability: [{ from_date: '2035-06-01', units: 2 }]
    }
  ];
  const resolved = S.resolveScheduleDates(
    plan(
      [
        step('A', 1, { start_date: '2026-01-07', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] }),
        step('B', 1, { start_date: '2045-01-07', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] })
      ],
      resources
    )
  );
  const startMs = performance.now();
  const [load] = L.resourceLoads(resolved);
  const elapsed = performance.now() - startMs;
  assert.ok(elapsed < 50, `Expected < 50ms, got ${elapsed.toFixed(1)}ms`);
  assert.deepEqual(load.spans, [
    { from_date: '2026-01-07', to_date: '2026-01-08', demand: 1, available: 1, stepIds: ['A'] },
    { from_date: '2026-01-08', to_date: '2035-06-01', demand: 0, available: 1, stepIds: [] },
    { from_date: '2035-06-01', to_date: '2045-01-07', demand: 0, available: 2, stepIds: [] },
    { from_date: '2045-01-07', to_date: '2045-01-08', demand: 1, available: 2, stepIds: ['B'] }
  ]);
});

test('matches day-by-day reference and overloadedSteps across 200 random plans', () => {
  let seed = 42;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 65536) % n;
  };
  const unitChoices = [0.1, 0.2, 0.3, 0.5, 1, 1.5, 2];

  for (let pIdx = 0; pIdx < 200; pIdx++) {
    const resCount = 1 + rand(4);
    const resources = [];
    for (let r = 0; r < resCount; r++) {
      const avail = [];
      for (let k = rand(3); k > 0; k--) {
        avail.push({ from_date: S.addDaysIso('2026-01-01', rand(40)), units: unitChoices[rand(unitChoices.length)] });
      }
      resources.push({
        id: `R${r}`,
        name: `Res ${r}`,
        kind: r % 2 === 0 ? 'crew' : 'machine',
        units: rand(5) === 0 ? 0 : unitChoices[rand(unitChoices.length)],
        ...(avail.length ? { availability: avail } : {})
      });
    }

    const steps = [];
    const nSteps = 2 + rand(12);
    for (let i = 0; i < nSteps; i++) {
      const links = [];
      if (i > 0 && rand(2) === 0) links.push(link(`S${rand(i)}`, ['FS', 'SS', 'FF', 'SF'][rand(4)], rand(5) - 2));
      const assignments = [];
      for (let k = rand(3); k > 0; k--) {
        assignments.push({ resource_id: `R${rand(resCount)}`, units: unitChoices[rand(unitChoices.length)] });
      }
      const st = step(`S${i}`, rand(7) === 0 ? 0 : 1 + rand(8), {
        start_date: S.addDaysIso('2026-01-01', rand(25)),
        links,
        ...(assignments.length ? { assignments } : {})
      });
      if (rand(3) === 0) st.calendar_id = ['SAT', 'WE', 'ALL'][rand(3)];
      if (rand(4) === 0) {
        st.production = {
          measure: 'volume',
          rate_per_day: 10,
          crews: unitChoices[rand(unitChoices.length)],
          crew_id: `R${rand(resCount)}`,
          quantity: 10
        };
      }
      steps.push(st);
    }

    const resolved = S.resolveScheduleDates(plan(steps, resources));
    const loads = L.resourceLoads(resolved);
    assert.equal(loads.length, resources.length);

    // Check parity with overloadedSteps() from resources.ts
    const expectedOverloaded = R.overloadedSteps(resolved);
    const derivedOverloaded = new Map();
    for (const load of loads) {
      for (let i = 1; i < load.spans.length; i++) {
        assert.equal(load.spans[i - 1].to_date, load.spans[i].from_date, `gap in plan ${pIdx}`);
      }
      const seenSteps = new Set();
      let peakCheck = 0;
      let overDaysCheck = 0;
      const resource = resources.find((r) => r.id === load.resourceId);
      for (const sp of load.spans) {
        assert.ok(sp.from_date < sp.to_date);
        if (sp.demand > peakCheck) peakCheck = sp.demand;
        const spanDays = S.diffDaysIso(sp.from_date, sp.to_date);
        if (sp.demand > sp.available + 1e-6) {
          overDaysCheck += spanDays;
          for (const id of sp.stepIds) seenSteps.add(id);
        }
        // Spot-check every day inside the span against naive calendarOf + isWorkingDay + unitsOn + demandOf
        for (let d = sp.from_date; d < sp.to_date; d = S.addDaysIso(d, 1)) {
          assert.equal(sp.available, R.unitsOn(resource, d), `unitsOn mismatch plan ${pIdx} ${d}`);
          let dayDemand = 0;
          const daySteps = [];
          const cyclic = new Set(resolved.cyclicStepIds);
          for (const s of resolved.schedule.steps) {
            if (s.duration_days === 0 || cyclic.has(s.id)) continue;
            if (d < s.start_date || d >= s.end_date) continue;
            if (!C.isWorkingDay(d, C.calendarOf(resolved.schedule, s))) continue;
            const found = R.demandOf(resolved.schedule, s).find((a) => a.resource_id === load.resourceId);
            if (found) {
              dayDemand += found.units;
              daySteps.push(s.id);
            }
          }
          assert.ok(Math.abs(sp.demand - dayDemand) <= 1e-6, `demand mismatch plan ${pIdx} ${d}`);
          assert.deepEqual(sp.stepIds, daySteps, `stepIds mismatch plan ${pIdx} ${d}`);
        }
      }
      assert.ok(Math.abs(load.peak - peakCheck) <= 1e-6);
      assert.equal(load.overloadedDays, overDaysCheck);
      for (const id of seenSteps) {
        derivedOverloaded.set(id, [...(derivedOverloaded.get(id) ?? []), load.resourceId]);
      }
    }

    assert.deepEqual(
      [...derivedOverloaded.entries()].sort(),
      [...expectedOverloaded.entries()].sort(),
      `overloadedSteps mismatch in plan ${pIdx}`
    );
  }
});

test('computes resourceLoads for 2,000 tasks and 20 resources quickly', () => {
  const resources = Array.from({ length: 20 }, (_, i) => ({
    id: `R${i}`,
    name: `Resource ${i}`,
    kind: i % 2 === 0 ? 'crew' : 'machine',
    units: 3
  }));
  const steps = Array.from({ length: 2000 }, (_, i) =>
    step(`T${i}`, 1 + (i % 10), {
      start_date: S.addDaysIso('2026-01-05', (i * 2) % 365),
      calendar_id: i % 4 === 0 ? 'SAT' : i % 5 === 0 ? 'ALL' : undefined,
      assignments: [
        { resource_id: `R${i % 20}`, units: 1 },
        { resource_id: `R${(i + 7) % 20}`, units: 0.5 }
      ]
    })
  );
  const resolved = S.resolveScheduleDates(plan(steps, resources));
  const t0 = performance.now();
  const loads = L.resourceLoads(resolved);
  const ms = performance.now() - t0;
  assert.equal(loads.length, 20);
  assert.ok(ms < 500, `Expected < 500ms, got ${ms.toFixed(1)}ms`);
  console.log(`  2,000 tasks x 20 resources: ${ms.toFixed(1)} ms`);
});

test('ResourceHistogram.module.css uses only tokens.css colours with WCAG AA contrast', () => {
  const { contrastRatio, parseCssColor, parseCssTokens, resolveTokenValue } = Contrast;
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tokensCss = readFileSync(path.join(repo, 'src/ui/styles/tokens.css'), 'utf8');
  const histCss = readFileSync(
    path.join(repo, 'src/ui/components/gantt/ResourceHistogram.module.css'),
    'utf8'
  );
  assert.doesNotMatch(histCss, /#[0-9a-f]{3,8}\b/i, 'Hardcoded hex colour found in ResourceHistogram.module.css');
  assert.doesNotMatch(histCss, /\brgba?\(/i, 'Hardcoded rgb/rgba colour found in ResourceHistogram.module.css');

  const tokens = parseCssTokens(tokensCss);
  const color = (name) => parseCssColor(resolveTokenValue(tokens, name));
  const pairs = [
    ['--text-primary', '--surface-panel'],
    ['--text-primary', '--surface-rail'],
    ['--text-primary', '--surface-base'],
    ['--text-secondary', '--surface-rail'],
    ['--text-secondary', '--surface-panel'],
    ['--text-muted', '--surface-base'],
    ['--status-ok', '--surface-base'],
    ['--status-danger', '--surface-base'],
    ['--status-danger', '--surface-hover']
  ];
  for (const [fg, bg] of pairs) {
    const ratio = contrastRatio(color(fg), color(bg));
    assert.ok(ratio >= 4.5, `${fg} on ${bg} contrast ${ratio.toFixed(2)}:1 < 4.5:1`);
  }
});

if (process.exitCode) console.error('t214 FAILED');
else console.log(`t214 PASSED (${passed})`);
