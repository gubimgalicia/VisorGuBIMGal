// Cost of the plan and earned value (docs/21, B11): spread over days, frozen baseline, SPI, CPI, storage.
// Run: node --experimental-strip-types test/t237-earned-value-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const E = await import('../src/domain/schedule4d/earnedValue.ts');
const T = await import('../src/domain/schedule4d/tracking.ts');
const { addDaysIso, resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { isWorkingDay } = await import('../src/domain/schedule4d/calendar.ts');
const exchange = await import('../src/domain/schedule4d/exchange.ts');
const { pasteSteps } = await import('../src/ui/components/gantt/ganttBulk.ts');
const { parseAmount, formatIndex } = await import('../src/ui/components/cost/costFormat.ts');
const { sanitizeSchedule4dPayload, SESSION_SCHEMA_VERSION: version } = await import('../src/infrastructure/storage/sessionDb.ts');

const WEEK = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-03-04'] };
const near = (a, b, what = '') => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a}, expected ${b}`);
const step = (id, start_date, duration_days, more = {}) => ({
  id, name: id, phase: 'F', kind: 'construct', start_date, end_date: start_date, duration_days, predecessors: [], ifc_guids: [], ...more
});
const plan = (steps, more = {}) =>
  resolveScheduleDates({ version: '1', project_name: 'p', start_date: '2026-03-02', calendar: WEEK, steps, ...more }).schedule;
const costs = (byStep, currency = 'EUR') => ({ currency, decimals: 2, byStep, linked: 0, unlinked: 0 });
/** The plan with a baseline of today's costs, as the button saves it. */
const saved = (schedule, c) => ({ ...schedule, ...T.addBaseline(schedule, '2026-03-01', c) });
const change = (schedule, id, more) => ({ ...schedule, steps: schedule.steps.map((s) => (s.id === id ? { ...s, ...more } : s)) });

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

test('cost goes over the working days of each task; a milestone falls on its day', () => {
  // Monday 2 to Friday 6 of March, with the Wednesday off: four days.
  const p = plan([step('A', '2026-03-02', 4), step('M', '2026-03-05', 0)]);
  assert.equal(p.steps[0].end_date, '2026-03-07');
  const c = costs({ A: 400, M: 50 });
  const by = E.costMeter(p, c);
  assert.deepEqual(['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04'].map(by), [0, 100, 200, 200]);
  assert.deepEqual(['2026-03-05', '2026-03-06', '2030-01-01'].map(by), [350, 450, 450]);
});

test('500 random plans: the same as counting day by day', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 500; round++) {
    const own = { id: 'C', name: 'C', mode: 'workdays', workdays: [1 + random(3), 6], holidays: [] };
    const steps = Array.from({ length: 4 }, (_, i) =>
      step(`S${i}`, addDaysIso('2026-03-02', random(20)), random(9), random(2) ? { calendar_id: 'C' } : {})
    );
    const p = plan(steps, { calendars: [own], calendar: random(3) ? WEEK : undefined });
    const c = costs(Object.fromEntries(p.steps.map((s) => [s.id, random(100000) / 100 - 100])));
    const day = addDaysIso('2026-03-01', random(60));
    let want = 0;
    for (const s of p.steps) {
      const calendar = s.calendar_id ? own : p.calendar;
      const days = [];
      for (let d = s.start_date; d < s.end_date; d = addDaysIso(d, 1)) if (isWorkingDay(d, calendar)) days.push(d);
      if (days.length === 0) want += s.start_date <= day ? c.byStep[s.id] : 0;
      else want += (c.byStep[s.id] * days.filter((d) => d <= day).length) / days.length;
    }
    near(E.costMeter(p, c)(day), want, `round ${round}`);
    const parts = p.steps.reduce((sum, s) => sum + c.byStep[s.id] * E.elapsedPart(s, day, s.calendar_id ? own : p.calendar), 0);
    near(parts, want, `one by one, ${round}`);
  }
});

test('planned, earned and SPI come from the frozen costs, not from the new prices', () => {
  const before = plan([step('A', '2026-03-02', 4), step('B', '2026-03-09', 5)], { status_date: '2026-03-03' });
  let p = saved(before, costs({ A: 400, B: 1000 }));
  assert.equal(p.baseline.currency, 'EUR');
  p = change(p, 'A', { percent_complete: 25 });
  const dear = E.earnedValue(p, costs({ A: 9999, B: 1 }));
  assert.deepEqual([dear.budget, dear.planned, dear.earned, dear.spi, dear.actual], [1400, 200, 100, 0.5, undefined]);
  assert.deepEqual(E.earnedValue(p, null), dear, 'the budget may be closed');
  // Moving a task does not move what was planned.
  const later = plan(p.steps.map((s) => ({ ...s, start_date: '2026-04-06' })), { status_date: p.status_date, baseline: p.baseline });
  assert.equal(E.earnedValue(later, null).planned, 200);
  // Before any planned work there is no SPI, and without a status date no planned value.
  assert.equal(E.earnedValue({ ...p, status_date: '2026-02-01' }, null).spi, undefined);
  const undated = E.earnedValue({ ...p, status_date: undefined }, null);
  assert.deepEqual([undated.planned, undated.spi, undated.earned], [undefined, undefined, 100]);
});

test('CPI only from written costs, and only over the tasks that have them', () => {
  let p = saved(plan([step('A', '2026-03-02', 4), step('B', '2026-03-02', 4)]), costs({ A: 400, B: 1000 }));
  p = change(change(p, 'A', { percent_complete: 50 }), 'B', { percent_complete: 50 });
  assert.equal(E.earnedValue(p, null).actual, undefined, 'progress is not cost');
  p = change(p, 'A', { actual_cost: 250 });
  assert.deepEqual(E.earnedValue(p, null).actual, { cost: 250, earned: 200, tasks: 1, of: 2, cpi: 0.8 });
  p = change(p, 'A', { actual_cost: 0 });
  const free = E.earnedValue(p, null).actual;
  assert.deepEqual([free.tasks, free.cost, free.cpi], [1, 0, undefined], 'zero is written, but divides nothing');
});

test('tasks deleted or added since the baseline', () => {
  let p = saved(plan([step('A', '2026-03-02', 4), step('B', '2026-03-02', 4)], { status_date: '2026-03-31' }), costs({ A: 400, B: 600 }));
  p = { ...p, steps: [...p.steps.filter((s) => s.id !== 'B'), step('C', '2026-03-02', 1), step('D', '2026-03-02', 1)] };
  const v = E.earnedValue(p, costs({ A: 400, C: 70 }));
  assert.deepEqual([v.budget, v.planned, v.earned, v.outside], [1000, 1000, 0, 1]);
});

test('a baseline without a budget keeps the frozen costs, and an old one has none', () => {
  const p = plan([step('A', '2026-03-02', 4)]);
  const old = saved(p, null);
  assert.deepEqual([E.hasFrozenCosts(old.baseline), 'cost' in old.baseline.steps.A, 'currency' in old.baseline], [false, false, false]);
  assert.equal(E.earnedValue(old, costs({ A: 5 })), null);
  const first = saved(p, costs({ A: 400 }));
  assert.equal(saved(first, null).baseline.steps.A.cost, 400, 'one more');
  const replaced = T.changeActiveBaseline(first, { savedOn: '2026-03-09' }).baseline;
  assert.deepEqual([replaced.steps.A.cost, replaced.currency], [400, 'EUR']);
  assert.equal(T.changeActiveBaseline(first, { savedOn: '2026-03-09', costs: costs({ A: 7 }) }).baseline.steps.A.cost, 7);
  assert.equal(T.changeActiveBaseline(first, { name: 'Otra' }).baseline.steps.A.cost, 400);
  assert.equal(saved(p, costs({ B: 1 })).baseline.steps.A.cost, 0, 'a task without items costs nothing');
});

test('JSON, session and MS Project keep the costs; a copied task does not', () => {
  let p = saved(plan([step('A', '2026-03-02', 4), step('B', '2026-03-09', 5)]), costs({ A: 400.25, B: 0 }));
  p = saved(p, costs({ A: 500 }, 'USD'));
  p = change(p, 'A', { actual_cost: 123.45, percent_complete: 40, actual_start: '2026-03-02' });
  const json = exchange.parseScheduleJson(JSON.stringify(p));
  assert.deepEqual(json.baselines.map((b) => [b.currency, b.steps.A.cost]), [['EUR', 400.25], ['USD', 500]]);
  assert.equal(json.steps[0].actual_cost, 123.45);
  const session = sanitizeSchedule4dPayload({ version, data: { schedule: p, activeDate: '2026-03-02' } }).schedule;
  assert.deepEqual([session.steps[0].actual_cost, session.baseline.steps.A.cost], [123.45, 500]);
  const xml = exchange.exportMsProjectXml(p);
  const msp = exchange.parseMsProjectXml(xml);
  assert.deepEqual(msp.baselines.map((b) => [b.currency, b.steps.A.cost, b.steps.B.cost]), [['USD', 500, 0], ['EUR', 400.25, 0]]);
  assert.equal(msp.steps.find((s) => s.name === 'A').actual_cost, 123.45);
  near(E.earnedValue(msp, null).earned, E.earnedValue(p, null).earned, 'earned');
  // Another baseline saved in MS Project does not take the cost of ours.
  const moved = exchange.parseMsProjectXml(xml.replace(/(<Baseline>\s*<Number>0<\/Number>\s*<Start>)2026-03-02/, '$12026-03-03'));
  assert.equal(moved.baselines[0].steps.A.cost, undefined);
  const { steps: all, added } = pasteSteps(p.steps, [p.steps[0]], new Set(['A']), new Set(), p.baseline);
  assert.equal(all.find((s) => s.id === added[0]).actual_cost, undefined, 'copy');
});

test('wrong values in a file are left out', () => {
  const p = saved(plan([step('A', '2026-03-02', 4)]), costs({ A: 400 }));
  const raw = JSON.parse(JSON.stringify(p));
  raw.steps[0].actual_cost = '12';
  raw.baseline.steps.A.cost = 'x';
  const read = exchange.parseScheduleJson(JSON.stringify(raw));
  assert.equal(read.steps[0].actual_cost, undefined);
  assert.equal(E.frozenCost(read.baseline, 'A'), undefined);
  assert.equal(E.frozenCost(read.baseline, 'constructor'), undefined);
});

test('amounts are read as each language writes them', () => {
  const es = (text) => parseAmount(text, 'es-ES');
  const en = (text) => parseAmount(text, 'en-GB');
  assert.deepEqual(['1.250,50', '1250,5', '1.250', '1250.5', '1.250.000', '12 500 €', '-3', '0,125'].map(es), [1250.5, 1250.5, 1250, 1250.5, 1250000, 12500, -3, 0.125]);
  assert.deepEqual(['1,250.50', '1,250', '1.250', '1250,5'].map(en), [1250.5, 1250, 1.25, 1250.5]);
  assert.deepEqual(['', 'mucho', '1e5', '1.2.3', '12.50.00', '1,2,3', '--1'].map(es), [null, null, null, null, null, null, null]);
  assert.deepEqual([0.999, 1, 1.006].map(formatIndex).map((s) => s.replace(',', '.')), ['0.99', '1.00', '1.01']);
});

console.log(`t237: ${passed} passed`);
