// G6: Start-date driver explanation (explainStart) & panel CSS token audit.
// Run: node --experimental-strip-types test/t209-schedule-drivers-test.mjs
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

const { explainStart } = await import('../src/domain/schedule4d/scheduleDrivers.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { normalizeStepLinks } = await import('../src/domain/schedule4d/types.ts');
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
  project_name: 'Drivers Test',
  start_date: '2026-01-05',
  steps,
  ...extra
});

const linkKey = (l) => `${l.pred_id}:${l.type}:${l.lag_days}`;

/**
 * Property helper (from §5 & §8):
 * - Removing all reported drivers (while resetting the task's own start_date earlier so resolved
 *   dates do not stick) must change the resolved start_date.
 * - Removing any single link reported in slackLinks must leave start_date unchanged.
 */
function assertDriverProperty(schedule, stepId, earlierStart = '2025-01-01') {
  const resolved = resolveScheduleDates(schedule);
  const exp = explainStart(resolved, stepId);
  assert.ok(exp, `expected explanation for ${stepId}`);
  const target = resolved.schedule.steps.find((s) => s.id === stepId);
  assert.equal(exp.start, target.start_date);

  const hasOnlyOwnDate = exp.drivers.length === 1 && exp.drivers[0].kind === 'own-date';
  if (!hasOnlyOwnDate) {
    const driverLinkKeys = new Set(
      exp.drivers.filter((d) => d.kind === 'link').map((d) => linkKey(d.link))
    );
    const removeConstraint = exp.drivers.some((d) => d.kind === 'constraint');
    const removeActual = exp.drivers.some((d) => d.kind === 'actual');

    const withoutDrivers = {
      ...schedule,
      steps: schedule.steps.map((s) => {
        if (s.id !== stepId) return s;
        const keptLinks = normalizeStepLinks(s).filter((l) => !driverLinkKeys.has(linkKey(l)));
        const copy = {
          ...s,
          start_date: earlierStart,
          links: keptLinks,
          depends_on: [...new Set(keptLinks.map((l) => l.pred_id))]
        };
        if (removeConstraint) delete copy.constraint;
        if (removeActual) {
          delete copy.actual_start;
          delete copy.actual_finish;
        }
        return copy;
      })
    };
    const afterRemovingDrivers = resolveScheduleDates(withoutDrivers).schedule.steps.find(
      (s) => s.id === stepId
    );
    assert.notEqual(
      afterRemovingDrivers.start_date,
      exp.start,
      `removing drivers of ${stepId} should move start from ${exp.start}`
    );
  }

  for (const sl of exp.slackLinks) {
    const dropKey = linkKey(sl.link);
    const withoutSlack = {
      ...schedule,
      steps: schedule.steps.map((s) => {
        if (s.id !== stepId) return s;
        const keptLinks = normalizeStepLinks(s).filter((l) => linkKey(l) !== dropKey);
        return {
          ...s,
          links: keptLinks,
          depends_on: [...new Set(keptLinks.map((l) => l.pred_id))]
        };
      })
    };
    const afterRemovingSlack = resolveScheduleDates(withoutSlack).schedule.steps.find(
      (s) => s.id === stepId
    );
    assert.equal(
      afterRemovingSlack.start_date,
      exp.start,
      `removing slack link ${dropKey} of ${stepId} must not move start ${exp.start}`
    );
  }

  return exp;
}

await test('returns null for missing tasks and cyclic tasks (including downstream of a cycle)', () => {
  const resolved = resolveScheduleDates(
    scheduleOf([
      step('A', 5, { links: [link('B')] }),
      step('B', 5, { links: [link('A')] }),
      step('C', 3, { links: [link('B')] }),
      step('OK', 4)
    ])
  );
  assert.equal(explainStart(resolved, 'NOPE'), null);
  assert.equal(explainStart(resolved, 'A'), null);
  assert.equal(explainStart(resolved, 'B'), null);
  assert.equal(explainStart(resolved, 'C'), null);
  assert.deepEqual(explainStart(resolved, 'OK'), {
    stepId: 'OK',
    start: '2026-01-05',
    drivers: [{ kind: 'own-date' }],
    slackLinks: []
  });
});

await test('own-date applies when links are missing or only float-limiting constraints exist', () => {
  const s = scheduleOf([
    step('A', 5, { start_date: '2026-01-10', links: [link('GHOST')] }),
    step('B', 4, { start_date: '2026-01-12', constraint: { type: 'FNLT', date: '2026-01-20' } }),
    step('C', 4, { start_date: '2026-01-12', constraint: { type: 'SNLT', date: '2026-01-15' } })
  ]);
  const r = resolveScheduleDates(s);
  assert.deepEqual(explainStart(r, 'A').drivers, [{ kind: 'own-date' }]);
  assert.deepEqual(explainStart(r, 'B').drivers, [{ kind: 'own-date' }]);
  assert.deepEqual(explainStart(r, 'C').drivers, [{ kind: 'own-date' }]);
});

await test('explains ties, non-driving slack links, all 4 link types, and negative lags', () => {
  const s = scheduleOf([
    step('A', 10, { start_date: '2026-01-05' }), // ends 2026-01-15
    step('B', 8, { start_date: '2026-01-07' }), // ends 2026-01-15
    // Tied FS links from A (2026-01-15) and B (2026-01-15), plus slack SS from A (+2 -> 2026-01-07)
    step('TIE', 5, {
      links: [link('A', 'FS', 0), link('B', 'FS', 0), link('A', 'SS', 2)]
    }),
    // FF with negative lag (lead -2): A ends Jan 15 -> -2 -> Jan 13 -> subtract 4d = Jan 9
    step('FF_LEAD', 4, { links: [link('A', 'FF', -2)] }),
    // SF with positive lag (+10): A starts Jan 5 -> +10 -> Jan 15 -> subtract 3d = Jan 12
    step('SF_TASK', 3, { links: [link('A', 'SF', 10), link('B', 'SS', 1)] }),
    // FS with negative lag (lead -3): A ends Jan 15 -> Jan 12
    step('FS_LEAD', 5, { links: [link('A', 'FS', -3)] })
  ]);

  const tieExp = assertDriverProperty(s, 'TIE');
  assert.equal(tieExp.start, '2026-01-15');
  assert.deepEqual(
    tieExp.drivers.map((d) => (d.kind === 'link' ? `${d.link.pred_id}:${d.link.type}` : d.kind)),
    ['A:FS', 'B:FS']
  );
  assert.deepEqual(tieExp.slackLinks, [{ link: link('A', 'SS', 2), slackDays: 8 }]);

  const ffExp = assertDriverProperty(s, 'FF_LEAD');
  assert.equal(ffExp.start, '2026-01-09');
  assert.equal(ffExp.drivers.length, 1);
  assert.equal(ffExp.drivers[0].kind, 'link');
  assert.equal(ffExp.drivers[0].candidateStart, '2026-01-09');

  const sfExp = assertDriverProperty(s, 'SF_TASK');
  assert.equal(sfExp.start, '2026-01-12');
  assert.equal(sfExp.drivers[0].kind, 'link');
  assert.equal(sfExp.drivers[0].link.type, 'SF');
  assert.deepEqual(sfExp.slackLinks, [{ link: link('B', 'SS', 1), slackDays: 4 }]);

  const fsLeadExp = assertDriverProperty(s, 'FS_LEAD');
  assert.equal(fsLeadExp.start, '2026-01-12');
  assert.equal(fsLeadExp.drivers[0].kind, 'link');
});

await test('working calendar: Saturday constraint ties with Monday link, and holidays produce calendar driver', () => {
  // 2026-01-05 is Monday; 2026-01-06 (Tue) is a holiday.
  const workCal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };
  const s = scheduleOf(
    [
      // A: 4 working days -> Mon 5, Wed 7, Thu 8, Fri 9 -> end_date = Sat 2026-01-10
      step('A', 4, { start_date: '2026-01-05' }),
      // B: FS from A gives Mon 2026-01-12 (addScheduleDays snaps forward), SNET on Sat 2026-01-10 also snaps to Mon 2026-01-12.
      // Per §8: BOTH link and constraint drive Mon 2026-01-12, and calendar does NOT shift it since link already asked for Mon.
      step('TIE_SAT_MON', 3, {
        links: [link('A', 'FS', 0)],
        constraint: { type: 'SNET', date: '2026-01-10' }
      }),
      // C: SNET on holiday Tue 2026-01-06 alone -> snapped to Wed 2026-01-07 -> constraint + calendar drivers.
      step('HOLIDAY_SNET', 2, {
        constraint: { type: 'SNET', date: '2026-01-06' }
      }),
      // D: FNET on Fri 2026-01-16 with 3 working days -> Wed 14, Thu 15, Fri 16 -> start Wed 2026-01-14.
      step('FNET_TASK', 3, {
        links: [link('A', 'FS', 0)],
        constraint: { type: 'FNET', date: '2026-01-16' }
      })
    ],
    { calendar: workCal }
  );

  const tieExp = assertDriverProperty(s, 'TIE_SAT_MON');
  assert.equal(tieExp.start, '2026-01-12');
  assert.deepEqual(
    tieExp.drivers.map((d) => d.kind),
    ['link', 'constraint']
  );
  assert.deepEqual(tieExp.slackLinks, []);

  const holExp = assertDriverProperty(s, 'HOLIDAY_SNET');
  assert.equal(holExp.start, '2026-01-07');
  assert.deepEqual(holExp.drivers, [
    { kind: 'constraint', constraint: { type: 'SNET', date: '2026-01-06' } },
    { kind: 'calendar', from: '2026-01-06', to: '2026-01-07' }
  ]);

  const fnetExp = assertDriverProperty(s, 'FNET_TASK');
  assert.equal(fnetExp.start, '2026-01-14');
  assert.deepEqual(fnetExp.drivers, [
    { kind: 'constraint', constraint: { type: 'FNET', date: '2026-01-16' } }
  ]);
  // A's FS link asks for Mon 2026-01-12; FNET starts Wed 2026-01-14 -> 2 working days of slack (Mon 12, Tue 13).
  assert.deepEqual(fnetExp.slackLinks, [{ link: link('A', 'FS', 0), slackDays: 2 }]);
});

await test('MSO, MFO, and actual_start override links and report negative slackDays for unmet links', () => {
  const workCal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: [] };
  const s = scheduleOf(
    [
      step('A', 5, { start_date: '2026-01-05' }), // Mon 5..Fri 9 -> end Sat 10 -> FS gives Mon 12
      step('EARLY', 1, { start_date: '2026-01-05' }), // Mon 5 -> end Tue 6 -> FS gives Tue 6
      // MSO on Thu 2026-01-08: EARLY (Tue 6) has +2 working days slack; A (Mon 12) is unmet (-2 working days: Thu 8, Fri 9)
      step('MSO_TASK', 3, {
        links: [link('EARLY', 'FS', 0), link('A', 'FS', 0)],
        constraint: { type: 'MSO', date: '2026-01-08' }
      }),
      // MSO on Saturday 2026-01-10 -> snapped to Mon 2026-01-12 -> constraint + calendar
      step('MSO_SAT', 2, {
        links: [link('EARLY', 'FS', 0)],
        constraint: { type: 'MSO', date: '2026-01-10' }
      }),
      // Started task on Wed 2026-01-07: EARLY (Tue 6) has +1 slack; A (Mon 12) is unmet (-3 working days: Wed 7, Thu 8, Fri 9)
      step('STARTED', 4, {
        links: [link('EARLY', 'FS', 0), link('A', 'FS', 0)],
        actual_start: '2026-01-07',
        percent_complete: 25
      }),
      // Finished milestone: starts on actual_finish
      step('MILE_DONE', 0, {
        links: [link('A', 'FS', 0)],
        actual_start: '2026-01-08',
        actual_finish: '2026-01-09',
        percent_complete: 100
      })
    ],
    { calendar: workCal }
  );

  const msoExp = assertDriverProperty(s, 'MSO_TASK');
  assert.equal(msoExp.start, '2026-01-08');
  assert.deepEqual(msoExp.drivers, [
    { kind: 'constraint', constraint: { type: 'MSO', date: '2026-01-08' } }
  ]);
  // Sorted ascending: unmet link first (-2), then positive slack (+2).
  assert.deepEqual(msoExp.slackLinks, [
    { link: link('A', 'FS', 0), slackDays: -2 },
    { link: link('EARLY', 'FS', 0), slackDays: 2 }
  ]);

  const msoSatExp = assertDriverProperty(s, 'MSO_SAT');
  assert.equal(msoSatExp.start, '2026-01-12');
  assert.deepEqual(msoSatExp.drivers, [
    { kind: 'constraint', constraint: { type: 'MSO', date: '2026-01-10' } },
    { kind: 'calendar', from: '2026-01-10', to: '2026-01-12' }
  ]);

  const startedExp = assertDriverProperty(s, 'STARTED');
  assert.equal(startedExp.start, '2026-01-07');
  assert.deepEqual(startedExp.drivers, [{ kind: 'actual', date: '2026-01-07' }]);
  assert.deepEqual(startedExp.slackLinks, [
    { link: link('A', 'FS', 0), slackDays: -3 },
    { link: link('EARLY', 'FS', 0), slackDays: 1 }
  ]);

  const mileExp = assertDriverProperty(s, 'MILE_DONE');
  assert.equal(mileExp.start, '2026-01-09');
  assert.deepEqual(mileExp.drivers, [{ kind: 'actual', date: '2026-01-09' }]);
  assert.deepEqual(mileExp.slackLinks, [{ link: link('A', 'FS', 0), slackDays: -1 }]);
});

await test('randomized DAG property test across all link types, lags, constraints, holidays, and actuals', () => {
  // Deterministic PRNG (mulberry32) so failures are always reproducible.
  let seed = 0x20261228;
  const rand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

  const linkTypes = ['FS', 'SS', 'FF', 'SF'];
  const constraints = ['SNET', 'FNET', 'SNLT', 'FNLT', 'MSO', 'MFO'];
  const workCal = {
    mode: 'workdays',
    workdays: [1, 2, 3, 4, 5],
    holidays: ['2026-01-06', '2026-01-19', '2026-02-02', '2026-02-17']
  };
  const isoDay = (offset) => {
    const d = new Date(Date.UTC(2026, 0, 5 + offset));
    return d.toISOString().slice(0, 10);
  };

  let checkedTasks = 0;
  for (let trial = 0; trial < 80; trial++) {
    const useWorkCal = trial % 2 === 1;
    const count = int(4, 14);
    const steps = [];
    for (let i = 0; i < count; i++) {
      const id = `T${i}`;
      const dur = rand() < 0.12 ? 0 : int(1, 8);
      const links = [];
      if (i > 0 && rand() < 0.85) {
        const nLinks = int(1, Math.min(3, i));
        for (let k = 0; k < nLinks; k++) {
          const pred = `T${int(0, i - 1)}`;
          const type = pick(linkTypes);
          const lag = int(-3, 5);
          links.push(link(pred, type, lag));
        }
      }
      const extra = {
        start_date: isoDay(int(0, 15)),
        links
      };
      if (rand() < 0.3) {
        extra.constraint = { type: pick(constraints), date: isoDay(int(2, 45)) };
      }
      if (rand() < 0.12) {
        const aStart = isoDay(int(0, 20));
        extra.actual_start = aStart;
        if (rand() < 0.4) {
          extra.actual_finish = isoDay(int(20, 28));
          extra.percent_complete = 100;
        }
      }
      steps.push(step(id, dur, extra));
    }

    const sched = scheduleOf(steps, useWorkCal ? { calendar: workCal } : {});
    const resolved = resolveScheduleDates(sched);
    for (const st of resolved.schedule.steps) {
      const exp = explainStart(resolved, st.id);
      assert.ok(exp, `trial ${trial} ${st.id}`);
      assert.equal(exp.start, st.start_date);
      assert.ok(exp.drivers.length >= 1, `trial ${trial} ${st.id} must have >=1 driver`);

      // Removing any slack link must NEVER change start_date.
      for (const sl of exp.slackLinks) {
        const dropKey = linkKey(sl.link);
        const mod = {
          ...sched,
          steps: sched.steps.map((s) => {
            if (s.id !== st.id) return s;
            const kept = normalizeStepLinks(s).filter((l) => linkKey(l) !== dropKey);
            return { ...s, links: kept, depends_on: [...new Set(kept.map((l) => l.pred_id))] };
          })
        };
        const after = resolveScheduleDates(mod).schedule.steps.find((s) => s.id === st.id);
        assert.equal(
          after.start_date,
          exp.start,
          `trial ${trial} ${st.id}: removing slack link ${dropKey} moved start ${exp.start} -> ${after.start_date}`
        );
      }

      // For normal (non-actual, non-MSO/MFO, non-own-date) steps, removing all drivers must move start.
      const isOverride =
        exp.drivers.some((d) => d.kind === 'actual') ||
        (st.constraint && (st.constraint.type === 'MSO' || st.constraint.type === 'MFO'));
      const isOwnDate = exp.drivers.length === 1 && exp.drivers[0].kind === 'own-date';
      if (!isOverride && !isOwnDate) {
        assertDriverProperty(sched, st.id, '2024-01-01');
      }
      checkedTasks++;
    }
  }
  assert.ok(checkedTasks >= 500, `expected >= 500 checked tasks, got ${checkedTasks}`);
});

await test('TaskDriversPanel.module.css uses only tokens.css colours with WCAG AA text contrast', () => {
  const css = readFileSync(
    path.join(REPO, 'src/ui/components/gantt/TaskDriversPanel.module.css'),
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

console.log(`t209-schedule-drivers-test: ${passed} passed`);
