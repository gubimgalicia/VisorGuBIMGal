// G9: resource levelling (SSGS), priority order, fixed tasks, unresolved reasons, random plans & 2,000-task benchmark.
// Run: node --experimental-strip-types test/t215-leveling-test.mjs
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

const S = await import('../src/domain/schedule4d/schedule.ts');
const L = await import('../src/domain/schedule4d/resourceLoad.ts');
const Lev = await import('../src/domain/schedule4d/leveling.ts');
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
  project_name: 'leveling-test',
  start_date: '2026-01-05',
  calendar: monFri,
  calendars,
  resources,
  steps,
  ...extra
});

const mapDates = (res) =>
  Object.fromEntries(res.schedule.steps.map((s) => [s.id, `${s.start_date}..${s.end_date}`]));

test('priority order: lower float first, then earlier start, then plan order', () => {
  const resources = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }];
  // A (dur 2, starts Jan 5) has float 3; B (dur 5, starts Jan 5) is critical (float 0) -> B stays, A moves!
  const pFloat = plan(
    [
      step('A', 2, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] }),
      step('B', 5, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] })
    ],
    resources
  );
  const propFloat = Lev.levelSchedule(pFloat, { withinFloat: false });
  assert.deepEqual(
    propFloat.moves.map((m) => [m.stepId, m.to_date]),
    [['A', '2026-01-10']]
  );
  assert.deepEqual(propFloat.unresolved, []);

  // Tie on float: C starts Jan 6 (dur 4, float 0), D starts Jan 5 (dur 5, float 0) -> D starts earlier so C moves!
  const pStart = plan(
    [
      step('C', 4, { start_date: '2026-01-06', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] }),
      step('D', 5, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] })
    ],
    resources
  );
  const propStart = Lev.levelSchedule(pStart, { withinFloat: false });
  assert.deepEqual(
    propStart.moves.map((m) => [m.stepId, m.to_date]),
    [['C', '2026-01-10']]
  );

  // Tie on float and start: first in plan order stays, second moves.
  const pOrder = plan(
    [
      step('FIRST', 3, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] }),
      step('SECOND', 3, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] })
    ],
    resources
  );
  const propOrder = Lev.levelSchedule(pOrder, { withinFloat: false });
  assert.deepEqual(
    propOrder.moves.map((m) => [m.stepId, m.to_date]),
    [['SECOND', '2026-01-08']]
  );
});

test('fixed tasks (actual_start, MSO, MFO) occupy resources first and never move', () => {
  const resources = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }];
  // MOV is critical (float 0), while FIX has MSO on Jan 6 with float 2 -> FIX still occupies Jan 6..8 first!
  const p = plan(
    [
      step('MOV', 5, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] }),
      step('FIX', 2, {
        start_date: '2026-01-06',
        calendar_id: 'ALL',
        constraint: { type: 'MSO', date: '2026-01-06' },
        assignments: [{ resource_id: 'R1', units: 1 }]
      })
    ],
    resources
  );
  const prop = Lev.levelSchedule(p, { withinFloat: false });
  assert.deepEqual(
    prop.moves.map((m) => [m.stepId, m.to_date]),
    [['MOV', '2026-01-08']]
  );
  assert.deepEqual(prop.unresolved, []);

  // Two fixed tasks (actual_start + MFO) competing for 1 unit -> fixed-tasks unresolved
  const pFixed = plan(
    [
      step('STARTED', 3, {
        start_date: '2026-01-05',
        actual_start: '2026-01-05',
        calendar_id: 'ALL',
        assignments: [{ resource_id: 'R1', units: 1 }]
      }),
      step('MAND', 3, {
        start_date: '2026-01-05',
        calendar_id: 'ALL',
        constraint: { type: 'MFO', date: '2026-01-07' },
        assignments: [{ resource_id: 'R1', units: 1 }]
      })
    ],
    resources
  );
  const propFixed = Lev.levelSchedule(pFixed, { withinFloat: false });
  assert.deepEqual(propFixed.moves, []);
  assert.equal(propFixed.unresolved.length, 1);
  assert.equal(propFixed.unresolved[0].reason, 'fixed-tasks');
});

test('reports all three unresolved reasons accurately (exceeds-capacity, fixed-tasks, no-float)', () => {
  const resources = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }];

  // exceeds-capacity: single task asks for 2 units when capacity is 1
  const pCap = plan(
    [step('BIG', 2, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 2 }] })],
    resources
  );
  const propCap = Lev.levelSchedule(pCap, { withinFloat: false });
  assert.deepEqual(propCap.moves, []);
  assert.equal(propCap.unresolved.length, 1);
  assert.equal(propCap.unresolved[0].reason, 'exceeds-capacity');

  // no-float under withinFloat: true, resolved under withinFloat: false
  const pFloat = plan(
    [
      step('A', 4, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] }),
      step('B', 4, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] })
    ],
    resources
  );
  const propTight = Lev.levelSchedule(pFloat, { withinFloat: true });
  assert.equal(propTight.finishAfter, propTight.finishBefore);
  assert.equal(propTight.moves.length, 0);
  assert.equal(propTight.unresolved.length, 1);
  assert.equal(propTight.unresolved[0].reason, 'no-float');

  const propRelaxed = Lev.levelSchedule(pFloat, { withinFloat: false });
  assert.equal(propRelaxed.moves.length, 1);
  assert.equal(propRelaxed.unresolved.length, 0);
  assert.equal(propRelaxed.finishAfter, '2026-01-13');
});

test('respects per-task calendars, availability increases, and selective resourceIds', () => {
  // Mon-Fri task and Weekend task sharing 1 crew never collide!
  const resources = [
    { id: 'R1', name: 'Crew', kind: 'crew', units: 1 },
    { id: 'R2', name: 'Crane', kind: 'machine', units: 1, availability: [{ from_date: '2026-01-12', units: 2 }] }
  ];
  const pCal = plan(
    [
      step('WEEK', 5, { start_date: '2026-01-05', assignments: [{ resource_id: 'R1', units: 1 }] }),
      step('WEND', 2, { start_date: '2026-01-10', calendar_id: 'WE', assignments: [{ resource_id: 'R1', units: 1 }] })
    ],
    resources
  );
  const propCal = Lev.levelSchedule(pCal, { withinFloat: true });
  assert.deepEqual(propCal.moves, []);
  assert.deepEqual(propCal.unresolved, []);

  // Task needing 2 cranes waits until 2026-01-12 when capacity rises to 2.
  const pAvail = plan(
    [
      step('LIFT', 2, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R2', units: 2 }] }),
      step('C1', 3, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] }),
      step('C2', 3, { start_date: '2026-01-05', calendar_id: 'ALL', assignments: [{ resource_id: 'R1', units: 1 }] })
    ],
    resources
  );
  // Level only R2: LIFT moves to Jan 12, R1 overload is untouched and not in unresolved.
  const propR2Only = Lev.levelSchedule(pAvail, { withinFloat: false, resourceIds: ['R2'] });
  assert.deepEqual(
    propR2Only.moves.map((m) => [m.stepId, m.to_date, m.resourceIds]),
    [['LIFT', '2026-01-12', ['R2']]]
  );
  assert.deepEqual(propR2Only.unresolved, []);

  // Empty resourceIds levels nothing.
  const propNone = Lev.levelSchedule(pAvail, { withinFloat: false, resourceIds: [] });
  assert.deepEqual(propNone.moves, []);
  assert.deepEqual(propNone.unresolved, []);
});

test('does not worsen a shortage when one resource of a task lacks capacity forever', () => {
  // Crew drops from 1 to 0 on Jan 9 forever; Crane is busy on Jan 5-6 by task A.
  // Task B (dur 6, starts Jan 5) needs 1 crew + 1 crane: at Jan 5-10 it has 2 days of crew shortage (Jan 9-10).
  // Moving B to Jan 7 to free the crane would push B into 4 days of crew shortage (or 6 if moved to Jan 9).
  const resources = [
    { id: 'CREW', name: 'Crew', kind: 'crew', units: 1, availability: [{ from_date: '2026-01-09', units: 0 }] },
    { id: 'CRANE', name: 'Crane', kind: 'machine', units: 1 }
  ];
  const p = plan(
    [
      step('A', 2, {
        start_date: '2026-01-05',
        calendar_id: 'ALL',
        constraint: { type: 'MSO', date: '2026-01-05' },
        assignments: [{ resource_id: 'CRANE', units: 1 }]
      }),
      step('B', 6, {
        start_date: '2026-01-05',
        calendar_id: 'ALL',
        assignments: [
          { resource_id: 'CREW', units: 1 },
          { resource_id: 'CRANE', units: 1 }
        ]
      })
    ],
    resources
  );
  const beforeCrewOver = L.resourceLoads(S.resolveScheduleDates(p)).find((l) => l.resourceId === 'CREW').overloadedDays;
  const prop = Lev.levelSchedule(p, { withinFloat: false });
  const afterCrewOver = L.resourceLoads(S.resolveScheduleDates(Lev.applyLeveling(p, prop))).find(
    (l) => l.resourceId === 'CREW'
  ).overloadedDays;
  assert.equal(beforeCrewOver, 2);
  assert.equal(afterCrewOver, 2, 'levelling must not worsen the crew shortage');
  assert.deepEqual(prop.moves, []);
});

test('lists tasks pushed by links in moves (without putting step.leveling on them) and reports missed limits', () => {
  const resources = [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }];
  // A (fixed MSO, dur 3) and B (dur 3, float 0) compete on R1; C follows B (FS) with deadline & SNLT, no resources.
  const p = plan(
    [
      step('A', 3, {
        start_date: '2026-01-05',
        calendar_id: 'ALL',
        constraint: { type: 'MSO', date: '2026-01-05' },
        assignments: [{ resource_id: 'R1', units: 1 }]
      }),
      step('B', 3, {
        start_date: '2026-01-05',
        calendar_id: 'ALL',
        assignments: [{ resource_id: 'R1', units: 1 }],
        constraint: { type: 'FNLT', date: '2026-01-08' }
      }),
      step('C', 2, {
        start_date: '2026-01-08',
        calendar_id: 'ALL',
        links: [link('B', 'FS', 0)],
        constraint: { type: 'SNLT', date: '2026-01-09' },
        deadline: '2026-01-10'
      })
    ],
    resources
  );

  // withinFloat: true -> no moves, no missedLimits
  const propWithin = Lev.levelSchedule(p, { withinFloat: true });
  assert.deepEqual(propWithin.missedLimits, []);

  // withinFloat: false -> B moves from Jan 5 to Jan 8 (resource R1), C cascades from Jan 8 to Jan 11 (by links).
  const propFree = Lev.levelSchedule(p, { withinFloat: false });
  assert.deepEqual(
    propFree.moves.map((m) => [m.stepId, m.from_date, m.to_date, m.resourceIds]),
    [
      ['B', '2026-01-05', '2026-01-08', ['R1']],
      ['C', '2026-01-08', '2026-01-11', []]
    ]
  );
  // applyLeveling puts step.leveling on B only; C moves via its FS link.
  const applied = Lev.applyLeveling(p, propFree);
  assert.ok(applied.steps.find((s) => s.id === 'B').leveling);
  assert.equal(applied.steps.find((s) => s.id === 'C').leveling, undefined);
  const resolved = S.resolveScheduleDates(applied);
  assert.equal(resolved.schedule.steps.find((s) => s.id === 'C').start_date, '2026-01-11');

  // Missed limits: B misses FNLT (Jan 8 -> Jan 10, +2d), C misses SNLT (Jan 9 -> Jan 11, +2d) and deadline (Jan 10 -> Jan 12, +2d).
  assert.deepEqual(propFree.missedLimits, [
    { stepId: 'B', kind: 'FNLT', limit_date: '2026-01-08', actual_date: '2026-01-10', lateDays: 2 },
    { stepId: 'C', kind: 'SNLT', limit_date: '2026-01-09', actual_date: '2026-01-11', lateDays: 2 },
    { stepId: 'C', kind: 'deadline', limit_date: '2026-01-10', actual_date: '2026-01-12', lateDays: 2 }
  ]);
});

test('mandatory randomized property test across 250 random plans (withinFloat true & false)', () => {
  let seed = 2026;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 65536) % n;
  };
  const unitChoices = [0.1, 0.2, 0.5, 1, 1.5, 2];

  let totalMovesWithin = 0;
  let totalMovesFree = 0;

  for (let pIdx = 0; pIdx < 250; pIdx++) {
    const resCount = 1 + rand(4);
    const resources = [];
    for (let r = 0; r < resCount; r++) {
      const avail = [];
      for (let k = rand(3); k > 0; k--) {
        avail.push({
          from_date: S.addDaysIso('2026-01-05', rand(45)),
          units: rand(6) === 0 ? 0 : unitChoices[rand(unitChoices.length)]
        });
      }
      resources.push({
        id: `R${r}`,
        name: `Res ${r}`,
        kind: r % 2 === 0 ? 'crew' : 'machine',
        units: rand(8) === 0 ? 0 : unitChoices[rand(unitChoices.length)],
        ...(avail.length ? { availability: avail } : {})
      });
    }

    const nSteps = 3 + rand(14);
    const steps = [];
    for (let i = 0; i < nSteps; i++) {
      const links = [];
      for (let k = i > 0 ? rand(3) : 0; k > 0; k--) {
        links.push(link(`S${rand(i)}`, ['FS', 'SS', 'FF', 'SF'][rand(4)], rand(7) - 3));
      }
      const assignments = [];
      for (let k = rand(3); k > 0; k--) {
        assignments.push({ resource_id: `R${rand(resCount)}`, units: unitChoices[rand(unitChoices.length)] });
      }
      const st = step(`S${i}`, rand(7) === 0 ? 0 : 1 + rand(7), {
        start_date: S.addDaysIso('2026-01-05', rand(20)),
        links,
        ...(assignments.length ? { assignments } : {})
      });
      if (rand(3) === 0) st.calendar_id = ['SAT', 'WE', 'ALL'][rand(3)];
      if (rand(5) === 0) {
        st.constraint = {
          type: ['SNET', 'SNLT', 'FNET', 'FNLT', 'MSO', 'MFO'][rand(6)],
          date: S.addDaysIso('2026-01-05', rand(30))
        };
      }
      if (rand(6) === 0) {
        st.deadline = S.addDaysIso('2026-01-05', 5 + rand(30));
      }
      if (rand(10) === 0) {
        st.actual_start = S.addDaysIso('2026-01-05', rand(15));
        if (rand(2) === 0) st.actual_finish = S.addDaysIso(st.actual_start, rand(4));
      }
      if (rand(5) === 0) {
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

    const p = plan(steps, resources, { status_date: rand(3) === 0 ? '2026-01-14' : undefined });
    const baseResolved = S.resolveScheduleDates(Lev.clearLeveling(p));
    const baseDates = mapDates(baseResolved);

    for (const withinFloat of [true, false]) {
      const proposal = Lev.levelSchedule(p, { withinFloat });
      if (withinFloat) totalMovesWithin += proposal.moves.length;
      else totalMovesFree += proposal.moves.length;

      const label = `plan=${pIdx} withinFloat=${withinFloat}`;

      // 1. Applying proposal and resolving gives exact promised dates and project finish.
      const applied = Lev.applyLeveling(p, proposal);
      const afterResolved = S.resolveScheduleDates(applied);
      assert.equal(proposal.finishBefore, baseResolved.maxDate, label);
      assert.equal(afterResolved.maxDate, proposal.finishAfter, label);

      const afterById = new Map(afterResolved.schedule.steps.map((s) => [s.id, s]));
      const moveById = new Map(proposal.moves.map((m) => [m.stepId, m]));
      for (const m of proposal.moves) {
        const sAfter = afterById.get(m.stepId);
        assert.ok(sAfter, `${label} missing moved step ${m.stepId}`);
        assert.equal(sAfter.start_date, m.to_date, `${label} promised start mismatch on ${m.stepId}`);
        assert.ok(m.to_date > m.from_date, `${label} move did not delay ${m.stepId}`);
        assert.ok(m.delayDays >= 0, `${label} delayDays < 0 on ${m.stepId}`);
      }
      // Every task whose start moved (directly or via links) must appear in proposal.moves.
      for (const baseStep of baseResolved.schedule.steps) {
        const sAfter = afterById.get(baseStep.id);
        if (sAfter.start_date > baseStep.start_date) {
          assert.ok(moveById.has(baseStep.id), `${label} moved step ${baseStep.id} missing from proposal.moves`);
        } else {
          assert.ok(!moveById.has(baseStep.id), `${label} unmoved step ${baseStep.id} present in proposal.moves`);
        }
      }

      // 2. resourceLoads has no overloads beyond proposal.unresolved (exact span match).
      const actualOverloads = [];
      for (const load of L.resourceLoads(afterResolved)) {
        for (const sp of load.spans) {
          if (L.isOverloaded(sp.demand, sp.available)) {
            actualOverloads.push({ resourceId: load.resourceId, span: sp });
          }
        }
      }
      assert.deepEqual(
        actualOverloads,
        proposal.unresolved.map((u) => ({ resourceId: u.resourceId, span: u.span })),
        `${label} unresolved mismatch`
      );

      // 3. withinFloat keeps the project finish unchanged and causes no missed limits.
      if (withinFloat) {
        assert.equal(proposal.finishAfter, proposal.finishBefore, `${label} finish changed`);
        assert.equal(afterResolved.maxDate, baseResolved.maxDate, `${label} resolved maxDate changed`);
        assert.deepEqual(proposal.missedLimits, [], `${label} withinFloat caused missed limits`);
      } else {
        // Every moved task whose SNLT/FNLT/deadline is missed must appear in missedLimits.
        for (const sAfter of afterResolved.schedule.steps) {
          const baseStep = baseResolved.schedule.steps.find((x) => x.id === sAfter.id);
          if (sAfter.start_date <= baseStep.start_date && sAfter.end_date <= baseStep.end_date) continue;
          if (sAfter.deadline) {
            const limitExcl = S.addDaysIso(sAfter.deadline, 1);
            const missed = sAfter.duration_days === 0 ? sAfter.start_date > limitExcl : sAfter.end_date > limitExcl;
            const reported = proposal.missedLimits.some((ml) => ml.stepId === sAfter.id && ml.kind === 'deadline');
            assert.equal(reported, missed, `${label} deadline reporting mismatch on ${sAfter.id}`);
          }
        }
      }

      // 4. No task moves earlier than its unlevelled start date.
      for (const baseStep of baseResolved.schedule.steps) {
        const sAfter = afterById.get(baseStep.id);
        assert.ok(
          sAfter.start_date >= baseStep.start_date,
          `${label} step ${baseStep.id} moved earlier: ${baseStep.start_date} -> ${sAfter.start_date}`
        );
      }

      // 5. clearLeveling restores the exact original dates.
      const clearedResolved = S.resolveScheduleDates(Lev.clearLeveling(afterResolved.schedule));
      assert.deepEqual(mapDates(clearedResolved), baseDates, `${label} clearLeveling did not restore dates`);

      // 6. Levelling twice yields the exact same proposal as once.
      const secondProposal = Lev.levelSchedule(afterResolved.schedule, { withinFloat });
      assert.deepEqual(secondProposal, proposal, `${label} second levelling differed`);
    }
  }

  assert.ok(totalMovesWithin > 50, `Expected substantial withinFloat moves, got ${totalMovesWithin}`);
  assert.ok(totalMovesFree > 200, `Expected substantial unconstrained moves, got ${totalMovesFree}`);
  console.log(`  250 plans x 2 modes verified (moves: withinFloat=${totalMovesWithin}, free=${totalMovesFree})`);
});

test('levels 2,000 tasks and 20 resources in under 2 seconds', () => {
  const resources = Array.from({ length: 20 }, (_, i) => ({
    id: `R${i}`,
    name: `Resource ${i}`,
    kind: i % 2 === 0 ? 'crew' : 'machine',
    units: 2
  }));
  const steps = Array.from({ length: 2000 }, (_, i) =>
    step(`T${i}`, 2 + (i % 5), {
      start_date: S.addDaysIso('2026-01-05', (i * 2) % 300),
      calendar_id: i % 4 === 0 ? 'SAT' : i % 5 === 0 ? 'ALL' : undefined,
      links: i > 0 && i % 4 !== 0 ? [link(`T${i - 1}`)] : [],
      assignments: [{ resource_id: `R${i % 20}`, units: 1 }]
    })
  );
  const p = plan(steps, resources);

  const t0 = performance.now();
  const propWithin = Lev.levelSchedule(p, { withinFloat: true });
  const msWithin = performance.now() - t0;

  const t1 = performance.now();
  const propFree = Lev.levelSchedule(p, { withinFloat: false });
  const msFree = performance.now() - t1;

  console.log(
    `  2,000 tasks x 20 resources: withinFloat=${msWithin.toFixed(0)} ms (${propWithin.moves.length} moves), free=${msFree.toFixed(0)} ms (${propFree.moves.length} moves)`
  );
  assert.ok(msWithin < 2000, `withinFloat took ${msWithin.toFixed(0)} ms (>= 2000 ms)`);
  assert.ok(msFree < 2000, `free took ${msFree.toFixed(0)} ms (>= 2000 ms)`);
  assert.equal(propWithin.finishAfter, propWithin.finishBefore);
  assert.equal(propFree.unresolved.length, 0);
});

test('LevelingPanel.module.css uses only tokens.css colours with WCAG AA contrast', () => {
  const { contrastRatio, parseCssColor, parseCssTokens, resolveTokenValue } = Contrast;
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tokensCss = readFileSync(path.join(repo, 'src/ui/styles/tokens.css'), 'utf8');
  const panelCss = readFileSync(
    path.join(repo, 'src/ui/components/gantt/LevelingPanel.module.css'),
    'utf8'
  );
  assert.doesNotMatch(panelCss, /#[0-9a-f]{3,8}\b/i, 'Hardcoded hex colour found in LevelingPanel.module.css');
  assert.doesNotMatch(panelCss, /\brgba?\(/i, 'Hardcoded rgb/rgba colour found in LevelingPanel.module.css');

  const tokens = parseCssTokens(tokensCss);
  const color = (name) => parseCssColor(resolveTokenValue(tokens, name));
  const pairs = [
    ['--text-primary', '--surface-panel'],
    ['--text-primary', '--surface-rail'],
    ['--text-primary', '--surface-base'],
    ['--text-primary', '--surface-elevated'],
    ['--text-primary', '--accent-strong'],
    ['--text-primary', '--accent-hover'],
    ['--text-secondary', '--surface-elevated'],
    ['--text-secondary', '--surface-base'],
    ['--text-muted', '--surface-base'],
    ['--status-ok', '--surface-base'],
    ['--status-warn', '--surface-base'],
    ['--status-warn', '--surface-elevated'],
    ['--status-danger', '--surface-base'],
    ['--status-danger', '--surface-elevated'],
    ['--accent-text', '--surface-elevated']
  ];
  for (const [fg, bg] of pairs) {
    const ratio = contrastRatio(color(fg), color(bg));
    assert.ok(ratio >= 4.5, `${fg} on ${bg} contrast ${ratio.toFixed(2)}:1 < 4.5:1`);
  }
});

test('says when a resource would lack more than before, and whether the plan already has the delays', () => {
  const crane = { resource_id: 'G', units: 1 };
  const crew = (units) => ({ resource_id: 'C', units });
  const p = plan(
    [
      step('A', 5, { assignments: [crane, crew(1)] }),
      step('B', 5, { start_date: '2026-01-07', deadline: '2026-01-14', assignments: [crane, crew(1.5)] }),
      step('D', 4, { assignments: [crew(1)], links: [link('A')] }),
      step('E', 3, { start_date: '2026-01-21', assignments: [crew(4)] }),
      step('Z', 10, { links: [link('D')] })
    ],
    [
      { id: 'G', name: 'Crane', kind: 'machine', units: 1 },
      { id: 'C', name: 'Crew', kind: 'crew', units: 2, availability: [{ from_date: '2026-01-19', units: 3 }] }
    ],
    { calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5] } }
  );
  const proposal = Lev.levelSchedule(p, { withinFloat: false });
  // Before: 3 and 2 days short of 0.5, and 3 days short of 1. B lands on two of the last ones.
  assert.deepEqual(proposal.worse, [{ resourceId: 'C', before: 5.5, after: 6 }]);
  assert.equal(Lev.isLevelingApplied(p, proposal), false);
  const applied = S.resolveScheduleDates(Lev.applyLeveling(p, proposal)).schedule;
  assert.equal(Lev.isLevelingApplied(applied, proposal), true);
  assert.equal(Lev.isLevelingApplied(applied, Lev.levelSchedule(applied, { withinFloat: false })), true);
  assert.equal(Lev.isLevelingApplied(Lev.clearLeveling(applied), proposal), false);
  // Levelling only the crane still tells what happens to the crew that moves with it.
  assert.equal(Lev.levelSchedule(p, { withinFloat: false, resourceIds: ['G'] }).worse.every((w) => w.resourceId === 'C'), true);
});

if (process.exitCode) console.error('t215 FAILED');
else console.log(`t215 PASSED (${passed})`);
