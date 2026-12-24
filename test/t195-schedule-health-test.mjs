// G1: Schedule quality check (DCMA 14-point style health checks) & panel CSS token audit.
// Run: node --experimental-strip-types test/t195-schedule-health-test.mjs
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

const { checkScheduleHealth } = await import('../src/domain/schedule4d/scheduleHealth.ts');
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
  project_name: 'Health Test',
  start_date: '2026-01-05',
  steps,
  ...extra
});

const byCheck = (findings) => new Map(findings.map((f) => [f.check, f]));

await test('empty schedule and clean chains produce zero findings', () => {
  assert.deepEqual(checkScheduleHealth(scheduleOf([])), []);
  assert.deepEqual(checkScheduleHealth(scheduleOf([]), {}), []);
  assert.deepEqual(checkScheduleHealth(scheduleOf([step('A', 5)])), []);

  const chain = scheduleOf([
    step('A', 5),
    step('B', 8, { links: [fs('A')] }),
    step('M', 0, { links: [fs('B')] })
  ]);
  assert.deepEqual(checkScheduleHealth(chain), []);
  assert.deepEqual(checkScheduleHealth(chain, { A: 2, B: 1 }), [], 'milestones need no elements');
});

await test('open-start and open-finish allow one boundary task and skip finished tasks on open-finish', () => {
  const s = scheduleOf([
    step('A', 5, { start_date: '2026-01-05' }),
    step('B', 5, { start_date: '2026-01-12' }),
    step('C', 5, { links: [fs('A')] }),
    step('DONE', 3, {
      links: [fs('B')],
      actual_start: '2026-01-05',
      actual_finish: '2026-01-07',
      percent_complete: 100
    })
  ]);
  const map = byCheck(checkScheduleHealth(s));
  assert.deepEqual(map.get('open-start'), {
    check: 'open-start',
    severity: 'warning',
    stepIds: ['B'],
    checked: 4
  });
  // Unfinished open finishes: only C (DONE is finished, B has successor DONE).
  assert.equal(map.has('open-finish'), false);

  // Two unfinished tasks with no successor: the latest ending stays allowed, the earlier is flagged.
  const twoEnds = scheduleOf([
    step('A', 5),
    step('B', 3, { links: [fs('A')] }),
    step('C', 10, { links: [fs('A')] })
  ]);
  const endMap = byCheck(checkScheduleHealth(twoEnds));
  assert.deepEqual(endMap.get('open-finish'), {
    check: 'open-finish',
    severity: 'warning',
    stepIds: ['B'],
    checked: 3
  });
});

await test('cycles and missing predecessors are reported as errors', () => {
  const cyc = scheduleOf([
    step('A', 5, { links: [fs('B')] }),
    step('B', 5, { links: [fs('A')] }),
    step('C', 5, { links: [fs('GHOST')] })
  ]);
  const map = byCheck(checkScheduleHealth(cyc));
  assert.deepEqual(map.get('cycle'), {
    check: 'cycle',
    severity: 'error',
    stepIds: ['A', 'B'],
    checked: 3
  });
  assert.deepEqual(map.get('missing-predecessor'), {
    check: 'missing-predecessor',
    severity: 'error',
    stepIds: ['C'],
    checked: 3
  });
  // C has only a missing predecessor; A and B have mutual valid predecessors, so C is the sole open start.
  assert.equal(map.has('open-start'), false);
});

await test('lead, long-lag, non-fs-links and custom thresholds deduplicate per task', () => {
  const s = scheduleOf([
    step('A', 10),
    step('B', 10, {
      links: [
        { pred_id: 'A', type: 'SS', lag_days: -2 },
        { pred_id: 'A', type: 'FF', lag_days: 12 }
      ]
    }),
    step('C', 5, { depends_on: ['B'], lag_days: 10 }) // legacy link right at default threshold 10
  ]);
  const def = byCheck(checkScheduleHealth(s));
  assert.deepEqual(def.get('lead'), { check: 'lead', severity: 'warning', stepIds: ['B'], checked: 3 });
  assert.deepEqual(def.get('long-lag'), { check: 'long-lag', severity: 'warning', stepIds: ['B'], checked: 3 });
  assert.deepEqual(def.get('non-fs-links'), {
    check: 'non-fs-links',
    severity: 'info',
    stepIds: ['B'],
    checked: 3
  });

  // Lowering threshold to 9 catches C's legacy 10-day lag too.
  const strict = byCheck(checkScheduleHealth(s, undefined, { longLagDays: 9 }));
  assert.deepEqual(strict.get('long-lag').stepIds, ['B', 'C']);
});

await test('mandatory-date, negative-float, high-float and long-duration respect thresholds', () => {
  const s = scheduleOf([
    step('A', 50), // long duration (> 44)
    step('B', 5, { links: [fs('A')], constraint: { type: 'MSO', date: '2026-03-10' } }),
    step('C', 5, { links: [fs('B')], deadline: '2026-03-12' }), // finishes 2026-03-19 -> negative float
    step('D', 2, { links: [fs('A')], constraint: { type: 'SNET', date: '2026-02-24' } }),
    step('END', 0, { links: [fs('C'), fs('D')] })
  ]);
  const map = byCheck(checkScheduleHealth(s));
  assert.deepEqual(map.get('mandatory-date'), {
    check: 'mandatory-date',
    severity: 'warning',
    stepIds: ['B'],
    checked: 5
  });
  assert.deepEqual(map.get('long-duration'), {
    check: 'long-duration',
    severity: 'info',
    stepIds: ['A'],
    checked: 4
  });
  assert.equal(map.get('negative-float').severity, 'error');
  assert.ok(map.get('negative-float').stepIds.includes('C'));

  // High float on a short parallel branch when main branch is long.
  const parallel = scheduleOf([
    step('START', 2),
    step('LONG', 60, { links: [fs('START')] }),
    step('SHORT', 5, { links: [fs('START')] }),
    step('END', 0, { links: [fs('LONG'), fs('SHORT')] })
  ]);
  const pDef = byCheck(checkScheduleHealth(parallel));
  assert.deepEqual(pDef.get('high-float'), {
    check: 'high-float',
    severity: 'info',
    stepIds: ['SHORT'],
    checked: 4
  });
  assert.equal(byCheck(checkScheduleHealth(parallel, undefined, { highFloatDays: 60 })).has('high-float'), false);
  assert.equal(
    byCheck(checkScheduleHealth(parallel, undefined, { longDurationDays: 60 })).has('long-duration'),
    false
  );
});

await test('invalid-actual, missed-start and tasks in progress with status_date', () => {
  const s = scheduleOf(
    [
      step('OK_IP', 10, { actual_start: '2026-01-05', percent_complete: 40 }),
      step('LATE_UNSTARTED', 5, { start_date: '2026-01-08', links: [fs('OK_IP')] }),
      step('FUTURE_ACTUAL', 5, { actual_start: '2026-01-25', percent_complete: 10 }),
      step('INVERTED', 5, {
        links: [fs('OK_IP')],
        actual_start: '2026-01-10',
        actual_finish: '2026-01-08'
      }),
      step('ORPHAN_FINISH', 5, { links: [fs('OK_IP')], actual_finish: '2026-01-09' }),
      step('MANDATORY_UNSTARTED', 2, {
        links: [fs('OK_IP')],
        constraint: { type: 'MSO', date: '2026-01-06' }
      }),
      step('END', 0, {
        links: [
          fs('LATE_UNSTARTED'),
          fs('FUTURE_ACTUAL'),
          fs('INVERTED'),
          fs('ORPHAN_FINISH'),
          fs('MANDATORY_UNSTARTED')
        ]
      })
    ],
    { status_date: '2026-01-15' }
  );

  const map = byCheck(checkScheduleHealth(s));
  assert.deepEqual(map.get('invalid-actual'), {
    check: 'invalid-actual',
    severity: 'error',
    stepIds: ['FUTURE_ACTUAL', 'INVERTED', 'ORPHAN_FINISH'],
    checked: 7
  });
  // OK_IP forecast finishes 2026-01-22 (6 days left after 2026-01-15), so LATE_UNSTARTED starts 2026-01-22 (> status_date).
  // ORPHAN_FINISH starts 2026-01-22 (> status_date). MANDATORY_UNSTARTED has MSO so lateStarts excludes it.
  assert.equal(map.has('missed-start'), false);

  // An unstarted task scheduled on or before status_date triggers missed-start.
  const missed = scheduleOf(
    [
      step('A', 5, { start_date: '2026-01-05' }),
      step('B', 5, { links: [fs('A')] }),
      step('M', 2, { constraint: { type: 'MSO', date: '2026-01-06' }, links: [fs('A')] }),
      step('END', 0, { links: [fs('B'), fs('M')] })
    ],
    { status_date: '2026-01-12' }
  );
  assert.deepEqual(byCheck(checkScheduleHealth(missed)).get('missed-start'), {
    check: 'missed-start',
    severity: 'warning',
    stepIds: ['A', 'B'],
    checked: 4
  });
});

await test('working calendar with holidays drives CPM float checks accurately', () => {
  // 2026-01-05 is Monday; 2026-01-06 (Tue) is a holiday.
  // A: 5 working days -> Mon 5, Wed 7, Thu 8, Fri 9, Mon 12 -> end_date 2026-01-13 (last day Jan 12).
  // Deadline on 2026-01-09 (Fri) cannot be met because of the holiday -> negative float!
  const workCal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };
  const s = scheduleOf([step('A', 5, { deadline: '2026-01-09' })], { calendar: workCal });
  const map = byCheck(checkScheduleHealth(s));
  assert.deepEqual(map.get('negative-float'), {
    check: 'negative-float',
    severity: 'error',
    stepIds: ['A'],
    checked: 1
  });

  // Moving deadline to 2026-01-12 (inclusive last working day) clears negative float.
  const ok = scheduleOf([step('A', 5, { deadline: '2026-01-12' })], { calendar: workCal });
  assert.deepEqual(checkScheduleHealth(ok), []);
});

await test('no-elements runs only when stepMatchCounts is provided and skips milestones', () => {
  const s = scheduleOf([
    step('A', 5),
    step('B', 5, { links: [fs('A')] }),
    step('M', 0, { links: [fs('B')] })
  ]);
  assert.equal(byCheck(checkScheduleHealth(s)).has('no-elements'), false);
  const withCounts = byCheck(checkScheduleHealth(s, { A: 3, B: 0, M: 0 }));
  assert.deepEqual(withCounts.get('no-elements'), {
    check: 'no-elements',
    severity: 'info',
    stepIds: ['B'],
    checked: 2
  });
});

await test('ScheduleHealthPanel.module.css uses only tokens.css colours with WCAG AA text contrast', () => {
  const css = readFileSync(
    path.join(REPO, 'src/ui/components/gantt/ScheduleHealthPanel.module.css'),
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

console.log(`t195-schedule-health-test: ${passed} passed`);
