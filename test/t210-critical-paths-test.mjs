// G7: Ranked critical and near-critical paths (criticalPaths), 2000-task benchmark & CSS token audit.
// Run: node --experimental-strip-types test/t210-critical-paths-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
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

const { criticalPaths } = await import('../src/domain/schedule4d/criticalPaths.ts');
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

const link = (pred_id, type = 'FS', lag_days = 0) => ({ pred_id, type, lag_days });

const scheduleOf = (steps, extra = {}) => ({
  version: '1.0',
  project_name: 'Critical Paths Test',
  start_date: '2026-01-05',
  steps,
  ...extra
});

await test('empty, cyclic, invalid targetId, and maxPaths <= 0 return empty array', () => {
  assert.deepEqual(criticalPaths(resolveScheduleDates(scheduleOf([]))), []);

  const cyclic = resolveScheduleDates(
    scheduleOf([
      step('A', 4, { links: [link('B')] }),
      step('B', 4, { links: [link('A')] })
    ])
  );
  assert.deepEqual(criticalPaths(cyclic), []);

  const simple = resolveScheduleDates(scheduleOf([step('A', 4)]));
  assert.deepEqual(criticalPaths(simple, { targetId: 'MISSING' }), []);
  assert.deepEqual(criticalPaths(simple, { maxPaths: 0 }), []);
  assert.deepEqual(criticalPaths(simple), [{ rank: 1, stepIds: ['A'], slackDays: 0 }]);
});

await test('default target picks trailing finish milestone over predecessor with same exclusive end_date', () => {
  const r = resolveScheduleDates(
    scheduleOf([
      step('A', 5),
      step('B', 4, { links: [link('A')] }),
      step('FINISH', 0, { links: [link('B')] })
    ])
  );
  // B and FINISH both have end_date = 2026-01-14; FINISH is the sink and must be chosen as target.
  assert.deepEqual(criticalPaths(r), [
    { rank: 1, stepIds: ['A', 'B', 'FINISH'], slackDays: 0 }
  ]);
});

await test('ranks parallel branches by slackDays and places each task in at most one path', () => {
  const r = resolveScheduleDates(
    scheduleOf([
      step('START', 2),
      step('LONG_1', 6, { links: [link('START')] }),
      step('LONG_2', 4, { links: [link('LONG_1')] }), // finishes at +12
      step('MID_1', 3, { links: [link('START')] }),
      step('MID_2', 5, { links: [link('MID_1')] }), // finishes at +10 (slack 2)
      step('SHORT', 4, { links: [link('START')] }), // finishes at +6 (slack 6)
      step('END', 0, { links: [link('LONG_2'), link('MID_2'), link('SHORT')] })
    ])
  );

  const paths = criticalPaths(r);
  assert.deepEqual(paths, [
    { rank: 1, stepIds: ['START', 'LONG_1', 'LONG_2', 'END'], slackDays: 0 },
    { rank: 2, stepIds: ['MID_1', 'MID_2'], slackDays: 2 },
    { rank: 3, stepIds: ['SHORT'], slackDays: 6 }
  ]);

  // Every task appears once.
  const all = paths.flatMap((p) => p.stepIds);
  assert.equal(new Set(all).size, all.length);
});

await test('breaks ties deterministically by plan order and emits tied critical branch as rank 2 with 0 slack', () => {
  const s1 = resolveScheduleDates(
    scheduleOf([
      step('S', 2),
      step('ALPHA', 5, { links: [link('S')] }),
      step('BETA', 5, { links: [link('S')] }),
      step('E', 1, { links: [link('ALPHA'), link('BETA')] })
    ])
  );
  assert.deepEqual(criticalPaths(s1), [
    { rank: 1, stepIds: ['S', 'ALPHA', 'E'], slackDays: 0 },
    { rank: 2, stepIds: ['BETA'], slackDays: 0 }
  ]);

  // Swapping ALPHA and BETA order in the plan deterministically flips rank 1 and rank 2.
  const s2 = resolveScheduleDates(
    scheduleOf([
      step('S', 2),
      step('BETA', 5, { links: [link('S')] }),
      step('ALPHA', 5, { links: [link('S')] }),
      step('E', 1, { links: [link('ALPHA'), link('BETA')] })
    ])
  );
  assert.deepEqual(criticalPaths(s2), [
    { rank: 1, stepIds: ['S', 'BETA', 'E'], slackDays: 0 },
    { rank: 2, stepIds: ['ALPHA'], slackDays: 0 }
  ]);
});

await test('supports custom targetId, maxPaths, nested branches, workdays with holidays, and unmet MSO links', () => {
  // 2026-01-05 is Monday; 2026-01-06 (Tue) is a holiday.
  const workCal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };
  const r = resolveScheduleDates(
    scheduleOf(
      [
        step('S', 2),
        step('A', 6, { links: [link('S')] }),
        step('B', 4, { links: [link('S')] }), // slack 2 into M1
        step('B_SUB', 2, { links: [link('S')] }), // slack 2 into B2
        step('B2', 1, { links: [link('B'), link('B_SUB')] }),
        step('M1', 0, { links: [link('A'), link('B2')] }),
        // Post-milestone branch with MSO earlier than M1 -> negative slack for M1 -> LATE
        step('LATE', 3, {
          links: [link('M1')],
          constraint: { type: 'MSO', date: '2026-01-12' }
        })
      ],
      { calendar: workCal }
    )
  );

  // Target M1 explicitly and cap to 2 paths.
  const intoM1 = criticalPaths(r, { targetId: 'M1', maxPaths: 2 });
  assert.equal(intoM1.length, 2);
  assert.deepEqual(intoM1[0], { rank: 1, stepIds: ['S', 'A', 'M1'], slackDays: 0 });
  assert.deepEqual(intoM1[1], { rank: 2, stepIds: ['B', 'B2'], slackDays: 1 });

  // Target M1 with all paths includes B_SUB flowing into B2 with 2 working days slack.
  const allIntoM1 = criticalPaths(r, { targetId: 'M1', maxPaths: 5 });
  assert.deepEqual(allIntoM1[2], { rank: 3, stepIds: ['B_SUB'], slackDays: 2 });

  // Target LATE directly: MSO pins LATE alone on rank 1, and unmet link M1 -> LATE shows negative slack on rank 2.
  const intoLate = criticalPaths(r, { targetId: 'LATE', maxPaths: 3 });
  assert.deepEqual(intoLate[0], { rank: 1, stepIds: ['LATE'], slackDays: 0 });
  assert.ok(intoLate[1].slackDays < 0, `expected negative slack, got ${intoLate[1].slackDays}`);
  assert.deepEqual(intoLate[1].stepIds, ['S', 'A', 'M1']);
});

await test('computes criticalPaths on 2,000 tasks in under 200 ms (calendar and workdays modes)', () => {
  // 2,000-task multi-branch DAG: 5 parallel tracks of 399 tasks + START + FINISH + 3 side tasks,
  // with staggered durations and intra-track bypass links so all 5 paths visit ~2,000 tasks.
  const tracks = 5;
  const perTrack = 399;
  const steps = [step('START', 1)];
  const trackTails = [];

  for (let tr = 0; tr < tracks; tr++) {
    let prev = 'START';
    for (let j = 0; j < perTrack; j++) {
      const id = `T${tr}_${j}`;
      const links = [link(prev, 'FS', j % 29 === 0 ? 1 : 0)];
      if (j >= 4 && j % 5 === 0) links.push(link(`T${tr}_${j - 4}`, 'FS', 0));
      const dur = 6 - tr + (j % 2);
      steps.push(step(id, dur, { links }));
      prev = id;
    }
    trackTails.push(prev);
  }
  steps.push(step('FINISH', 0, { links: trackTails.map((id) => link(id, 'FS', 0)) }));
  for (let k = 0; steps.length < 2000; k++) {
    steps.push(step(`PAD_${k}`, 2, { links: [link('START', 'FS', k)] }));
  }
  assert.equal(steps.length, 2000);

  for (const [label, extra] of [
    ['calendar', {}],
    [
      'workdays',
      {
        calendar: {
          mode: 'workdays',
          workdays: [1, 2, 3, 4, 5],
          holidays: ['2026-01-06', '2026-05-01', '2026-07-25', '2026-12-25']
        }
      }
    ]
  ]) {
    const resolved = resolveScheduleDates(scheduleOf(steps, extra));
    const t0 = performance.now();
    const paths = criticalPaths(resolved, { maxPaths: 5 });
    const elapsedMs = performance.now() - t0;

    assert.equal(paths.length, 5, `${label}: expected 5 paths`);
    assert.equal(paths[0].rank, 1);
    assert.equal(paths[0].slackDays, 0);
    assert.equal(paths[0].stepIds[0], 'START');
    assert.equal(paths[0].stepIds[paths[0].stepIds.length - 1], 'FINISH');
    const seen = new Set();
    for (const p of paths) {
      for (const id of p.stepIds) {
        assert.equal(seen.has(id), false, `${label}: duplicate step ${id} across paths`);
        seen.add(id);
      }
    }
    assert.equal(seen.size, 1997, `${label}: expected all 5 tracks (1997 steps) visited`);
    console.log(`  bench 2000 tasks (${label}): ${elapsedMs.toFixed(1)} ms (${paths.length} paths, ${seen.size} steps)`);
    assert.ok(elapsedMs < 200, `${label}: took ${elapsedMs.toFixed(1)} ms, expected < 200 ms`);
  }
});

await test('CriticalPathsPanel.module.css uses only tokens.css colours with WCAG AA text contrast', () => {
  const css = readFileSync(
    path.join(REPO, 'src/ui/components/gantt/CriticalPathsPanel.module.css'),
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

console.log(`t210-critical-paths-test: ${passed} passed`);
