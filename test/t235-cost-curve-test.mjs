// B8: S-curve and monthly cash flow (costSchedule.ts): working-day uniform distribution,
// milestones, custom task calendars/holidays, certification/EV overlays, and randomized conservation.
// Run: node --experimental-strip-types test/t235-cost-curve-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { costLinks, leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { allocateCost, proposeCostLinks } = await import('../src/domain/cost/costTasks.ts');
const { costCurve, plannedCostAt } = await import('../src/domain/cost/costSchedule.ts');
const { parseScheduleJson } = await import('../src/domain/schedule4d/exchange.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/generated');
const near = (a, b, eps = 1e-6, label = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${label ? `${label}: ` : ''}${a} != ${b}`);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

test('building-5d: S-curve skips weekends, reaches exact linked PEM, and splits cleanly into Jan + Feb 2027', () => {
  const { budget, amounts } = readBudget(new Uint8Array(readFileSync(path.join(DIR, 'building-5d.bc3')))).value;
  const expected = JSON.parse(readFileSync(path.join(DIR, 'building-5d.expected.json'), 'utf8'));
  const plan = parseScheduleJson(readFileSync(path.join(DIR, 'building-5d.plan.json'), 'utf8'));
  const links = costLinks(budget, amounts);
  const own = new Map(plan.steps.map((s) => [s.id, new Set(s.ifc_guids)]));
  const proposal = proposeCostLinks(budget, links, plan.steps, own, { guids: new Set(), byCode: new Map() });
  const linkedSteps = plan.steps.map((s) =>
    proposal.changes.has(s.id) ? { ...s, cost_links: proposal.changes.get(s.id) } : s
  );
  const resolved = resolveScheduleDates({ ...plan, steps: linkedSteps });
  const allocation = allocateCost(budget, amounts, resolved.schedule.steps);
  const curve = costCurve(resolved, allocation);

  assert.equal(curve.linked, Number(expected.linked));
  assert.equal(curve.unlinked, Number(expected.unlinked));
  assert.equal(curve.total, Number(expected.pem));
  near(curve.linked + curve.unlinked, curve.total);

  // Starts on T1 start (2027-01-11, Mon) and finishes on T8 last working day (2027-02-22, Mon).
  assert.equal(curve.points[0].date, '2027-01-11');
  assert.equal(curve.points.at(-1).date, '2027-02-22');
  assert.equal(curve.points.at(-1).planned, curve.linked);

  // No weekend day appears with cost under Mon-Fri workdays calendar, and cumulative is non-decreasing.
  let prev = 0;
  for (const pt of curve.points) {
    const dow = new Date(`${pt.date}T00:00:00Z`).getUTCDay();
    assert.ok(dow !== 0 && dow !== 6, `weekend ${pt.date} should have no cost`);
    assert.ok(pt.planned >= prev - 1e-9, `monotonic at ${pt.date}`);
    prev = pt.planned;
  }

  // Monthly bars cover 2027-01 and 2027-02 and sum to exact linked PEM.
  assert.deepEqual(
    curve.monthly.map((m) => [m.month, m.startDate, m.endDate]),
    [
      ['2027-01', '2027-01-01', '2027-02-01'],
      ['2027-02', '2027-02-01', '2027-03-01']
    ]
  );
  near(curve.monthly[0].planned + curve.monthly[1].planned, curve.linked, 1e-6, 'monthly sum');
  assert.equal(curve.monthly.at(-1).cumulativePlanned, curve.linked);

  // plannedCostAt lookup for 4D playback.
  assert.equal(plannedCostAt(curve, '2027-01-10'), 0);
  assert.equal(plannedCostAt(curve, '2027-01-11'), curve.points[0].planned);
  assert.equal(plannedCostAt(curve, '2027-02-22'), curve.linked);
  assert.equal(plannedCostAt(curve, '2027-03-01'), curve.linked);
});

test('custom task calendar with holidays, milestones, gap months, and certification/EV overlays', () => {
  const bc3 =
    '~V|x|FIEBDC-3/2024|t||ANSI|\r\n' +
    '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\3\\3\\2\\EUR\\|\r\n' +
    '~C|R##||Root|1500|\r\n' +
    '~D|R##|01#\\1\\1\\|\r\n' +
    '~C|01#||Cap|1500|\r\n' +
    '~D|01#|A\\1\\1\\B\\1\\1\\C\\1\\1\\|\r\n' +
    '~C|A|u|Tarea con festivo|400|\r\n' +
    '~C|B|u|Hito entrega|600|\r\n' +
    '~C|C|u|Sin programar|500|\r\n';
  const { budget, amounts } = readBudget(Uint8Array.from(Buffer.from(bc3, 'latin1'))).value;

  const schedule = {
    version: '1.0',
    project_name: 'Calendarios y hitos',
    start_date: '2027-01-04',
    calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2027-01-06'] },
    steps: [
      {
        id: 'S1',
        name: 'Con festivo 6 enero',
        phase: 'Obra',
        kind: 'construct',
        duration_days: 4, // Mon 4, Tue 5, (skip Wed 6 holiday), Thu 7, Fri 8 -> 100 €/day
        start_date: '2027-01-04',
        end_date: '2027-01-09',
        depends_on: [],
        lag_days: 0,
        ifc_guids: [],
        cost_links: [{ item_id: '01/A', share: 1 }]
      },
      {
        id: 'M1',
        name: 'Hito marzo',
        phase: 'Obra',
        kind: 'construct',
        duration_days: 0, // Milestone: all 600 € on 2027-03-10, leaving Feb as a 0 € gap month
        start_date: '2027-03-10',
        end_date: '2027-03-10',
        depends_on: [],
        lag_days: 0,
        ifc_guids: [],
        cost_links: [{ item_id: '01/B', share: 1 }]
      }
    ]
  };
  const resolved = resolveScheduleDates(schedule);
  const allocation = allocateCost(budget, amounts, resolved.schedule.steps);
  const curve = costCurve(resolved, allocation, {
    certifications: [
      { date: '2027-01-31', amount: 350 },
      { date: '2027-03-15', amount: 900 }
    ],
    earnedByDate: [{ date: '2027-01-08', amount: 400 }]
  });

  assert.deepEqual([curve.linked, curve.unlinked, curve.total], [1000, 500, 1500]);
  // Holiday 2027-01-06 must NOT appear as a working cost day.
  assert.ok(!curve.points.some((p) => p.date === '2027-01-06'));
  assert.equal(curve.points.find((p) => p.date === '2027-01-04').dailyPlanned, 100);
  assert.equal(curve.points.find((p) => p.date === '2027-01-08').planned, 400);
  assert.equal(curve.points.find((p) => p.date === '2027-01-08').earned, 400);
  assert.equal(curve.points.find((p) => p.date === '2027-03-10').dailyPlanned, 600);
  assert.equal(curve.points.find((p) => p.date === '2027-03-10').planned, 1000);
  assert.equal(curve.points.find((p) => p.date === '2027-03-15').certified, 900);

  // Contiguous months: Jan (400), Feb (0 gap), Mar (600); certs Jan (350), Feb (0), Mar (550).
  assert.deepEqual(
    curve.monthly.map((m) => [m.month, m.planned, m.cumulativePlanned, m.certified, m.cumulativeCertified]),
    [
      ['2027-01', 400, 400, 350, 350],
      ['2027-02', 0, 400, 0, 350],
      ['2027-03', 600, 1000, 550, 900]
    ]
  );
});

test('100 random budgets and plans: linked + unlinked === total and curve/monthly sums always match linked', () => {
  let seed = 1337;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  for (let round = 0; round < 100; round++) {
    let bc3 = '~V|x|FIEBDC-3/2024|t||ANSI|\r\n~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\3\\3\\2\\EUR\\|\r\n~C|R##||r|0|\r\n';
    let rootD = '';
    for (let c = 0; c < 2; c++) {
      let capD = '';
      for (let i = 0; i < 4; i++) {
        const qty = (1 + rand() * 50).toFixed(3);
        const price = (1 + rand() * 150).toFixed(2);
        capD += `${c}.${i}\\1\\${qty}\\`;
        bc3 += `~C|${c}.${i}|m|x|${price}|\r\n`;
      }
      bc3 += `~C|C${c}#||c|0|\r\n~D|C${c}#|${capD}|\r\n`;
      rootD += `C${c}#\\1\\1\\`;
    }
    bc3 += `~D|R##|${rootD}|\r\n`;
    const { budget, amounts } = readBudget(Uint8Array.from(Buffer.from(bc3, 'latin1'))).value;
    const leaves = leavesOf(budget.root);

    const steps = Array.from({ length: 6 }, (_, s) => {
      const isMilestone = s === 5 && round % 3 === 0;
      const startDay = 4 + Math.floor(rand() * 25);
      const isoStart = `2027-01-${String(startDay).padStart(2, '0')}`;
      const dur = isMilestone ? 0 : 1 + Math.floor(rand() * 12);
      const cost_links = leaves
        .filter(() => rand() < 0.35)
        .map((l) => ({ item_id: l.id, share: Math.max(0.05, Number(rand().toFixed(2))) }));
      return {
        id: `S${s}`,
        name: `Step ${s}`,
        phase: 'P',
        kind: 'construct',
        duration_days: dur,
        start_date: isoStart,
        end_date: isoStart,
        depends_on: s > 0 && rand() < 0.5 ? [`S${s - 1}`] : [],
        lag_days: 0,
        ifc_guids: [],
        cost_links
      };
    });

    const resolved = resolveScheduleDates({
      version: '1.0',
      project_name: `R${round}`,
      start_date: '2027-01-04',
      calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5] },
      steps
    });
    const allocation = allocateCost(budget, amounts, resolved.schedule.steps);
    const curve = costCurve(resolved, allocation);

    near(curve.linked + curve.unlinked, curve.total, 1e-6, `round ${round} conservation`);
    assert.equal(curve.total, amounts.pem);
    if (curve.points.length > 0) {
      near(curve.points.at(-1).planned, curve.linked, 0.02, `round ${round} curve end`);
      const monthlySum = curve.monthly.reduce((acc, m) => acc + m.planned, 0);
      near(monthlySum, curve.linked, 0.02, `round ${round} monthly sum`);
    } else {
      assert.equal(curve.linked, 0);
    }
  }
});

console.log(`t235: ${passed} passed`);
