// C12: resources of the tasks: who lacks them, bulk edit, paste, deletion, filter and column.
// Run: node --experimental-strip-types test/t213-resources-ui-test.mjs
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

const C = await import('../src/domain/schedule4d/calendar.ts');
const S = await import('../src/domain/schedule4d/schedule.ts');
const R = await import('../src/domain/schedule4d/resources.ts');
const Load = await import('../src/domain/schedule4d/resourceLoad.ts');
const B = await import('../src/ui/components/gantt/ganttBulk.ts');
const V = await import('../src/ui/components/gantt/ganttView.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');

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
  id, name: id, phase: 'P', kind: 'construct', duration_days: days, start_date: '2026-01-05', end_date: '2026-01-06',
  depends_on: [], lag_days: 0, links: [], ifc_guids: [], ...over
});
const uses = (resource_id, units = 1) => ({ assignments: [{ resource_id, units }] });
const output = (over = {}) => ({ measure: 'volume', quantity: 10, rate_per_day: 5, crews: 2, ...over });
const resources = [
  { id: 'R1', name: 'Encofradores', kind: 'crew', units: 2 },
  { id: 'R2', name: 'Grúa', kind: 'machine', units: 1 }
];
const calendars = [{ id: 'WE', name: 'Fin de semana', mode: 'workdays', workdays: [0, 6] }];
const plan = (steps, extra = {}) => ({
  version: '1.0', project_name: 'x', start_date: '2026-01-05', calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5] },
  calendars, resources, steps, ...extra
});
const overloadedSteps = (resolved) => Load.overloadedSteps(Load.resourceLoads(resolved));
const lacking = (p) => Object.fromEntries(overloadedSteps(S.resolveScheduleDates(p)));

test('a task lacks a resource when, on one of its working days, more is needed than there is', () => {
  assert.deepEqual(lacking(plan([step('A', 3, uses('R2')), step('B', 3, uses('R2'))])), { A: ['R2'], B: ['R2'] });
  assert.deepEqual(lacking(plan([step('A', 3, uses('R1')), step('B', 3, uses('R1'))])), {}, 'just enough');
  assert.deepEqual(lacking(plan([step('A', 3, uses('R2')), step('B', 3, { ...uses('R2'), links: [link('A')] })])), {});
  assert.deepEqual(lacking(plan([step('A', 3, uses('R2', 2))])), { A: ['R2'] }, 'alone');
});

test('the crews of the output count, with the units assigned', () => {
  const crews = { production: output({ crew_id: 'R1' }) };
  assert.deepEqual(lacking(plan([step('A', 3, crews)])), {});
  assert.deepEqual(lacking(plan([step('A', 3, { ...crews, ...uses('R1') })])), { A: ['R1'] });
});

test('days off, milestones and deleted resources need nothing, and decimals add up', () => {
  const weekend = { ...uses('R2'), calendar_id: 'WE' };
  assert.deepEqual(lacking(plan([step('A', 10, uses('R2')), step('B', 2, weekend)])), {}, 'they never work on the same day');
  assert.deepEqual(lacking(plan([step('A', 3, uses('R2')), step('M', 0, uses('R2'))])), {});
  assert.deepEqual(lacking(plan([step('A', 3, uses('gone', 9))])), {});
  const part = [{ ...resources[1], units: 0.3 }];
  assert.deepEqual(lacking(plan([step('A', 3, uses('R2', 0.1)), step('B', 3, uses('R2', 0.2))], { resources: part })), {});
});

test('a change of availability counts from its date', () => {
  const later = (from_date) => [{ ...resources[1], availability: [{ from_date, units: 0 }] }];
  const one = (from) => lacking(plan([step('A', 3, uses('R2'))], { resources: later(from) }));
  assert.deepEqual(one('2026-01-08'), {}, 'after its last day');
  assert.deepEqual(one('2026-01-07'), { A: ['R2'] });
});

test('random plans: the same answer as counting task by task, day by day', () => {
  let seed = 13;
  const r = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 65536) % n;
  };
  let found = 0;
  for (let k = 0; k < 80; k++) {
    const steps = Array.from({ length: 10 }, (_, i) =>
      step(`s${i}`, r(6), {
        start_date: S.addDaysIso('2026-01-05', r(20)),
        calendar_id: r(3) === 0 ? 'WE' : undefined,
        assignments: [{ resource_id: 'R1', units: 1 + r(2) }, { resource_id: 'R2', units: 1 }].slice(r(2), 1 + r(2)),
        ...(r(3) === 0 ? { production: output({ crews: 1, crew_id: 'R1' }) } : {})
      })
    );
    const resolved = S.resolveScheduleDates(plan(steps));
    const p = resolved.schedule;
    const at = (s, date) => date >= s.start_date && date < s.end_date && C.isWorkingDay(date, C.calendarOf(p, s));
    const need = (s, id) => R.demandOf(p, s).find((d) => d.resource_id === id)?.units ?? 0;
    const result = overloadedSteps(resolved);
    for (const s of p.steps) {
      const expected = p.resources.filter((res) => {
        if (need(s, res.id) === 0) return false;
        for (let d = s.start_date; d < s.end_date; d = S.addDaysIso(d, 1)) {
          if (at(s, d) && p.steps.reduce((n, o) => n + (at(o, d) ? need(o, res.id) : 0), 0) > res.units) return true;
        }
        return false;
      });
      assert.deepEqual(result.get(s.id) ?? [], expected.map((x) => x.id), `${k} ${s.id}`);
      if (expected.length > 0) found++;
    }
  }
  assert.ok(found > 100, String(found));
});

test('2,000 tasks with resources take little time', () => {
  const steps = Array.from({ length: 2000 }, (_, i) =>
    step(`s${i}`, 1 + (i % 20), { ...uses(i % 2 ? 'R1' : 'R2'), links: i > 9 ? [link(`s${i - 10}`)] : [] })
  );
  const resolved = S.resolveScheduleDates(plan(steps));
  const t0 = performance.now();
  const size = overloadedSteps(resolved).size;
  const ms = performance.now() - t0;
  console.log(`  ${Math.round(ms)} ms, ${size} tasks`);
  assert.ok(ms < 500, String(ms));
});

test('in bulk, a resource is given, changed and taken away, and the others stay', () => {
  const p = plan([step('A', 3, uses('R1')), step('B', 3)]);
  const both = new Set(['A', 'B']);
  const change = (from, units) => B.changeSteps(from, both, { field: 'resource', value: { resource_id: 'R2', units } });
  const given = change(p, 1);
  assert.deepEqual(given.steps[0].assignments, [{ resource_id: 'R1', units: 1 }, { resource_id: 'R2', units: 1 }]);
  assert.deepEqual(given.steps[1].assignments, [{ resource_id: 'R2', units: 1 }]);
  assert.equal(change({ ...p, steps: given.steps }, 1).changed, false);
  assert.equal(change({ ...p, steps: given.steps }, 0.5).steps[0].assignments[1].units, 0.5);
  const taken = change({ ...p, steps: given.steps }, 0);
  assert.deepEqual(taken.steps.map((s) => s.assignments), [[{ resource_id: 'R1', units: 1 }], undefined]);
  assert.equal(change(p, 0).changed, false);
});

test('a new output for several tasks keeps the crew of each', () => {
  const p = plan([step('A', 3, { production: output({ crew_id: 'R1' }) }), step('B', 3)]);
  const value = { measure: 'area', rate_per_day: 9, crews: 1 };
  const next = B.changeSteps(p, new Set(['A', 'B']), { field: 'production', value }).steps;
  assert.equal(next[0].production.crew_id, 'R1');
  assert.equal('crew_id' in next[1].production, false);
});

test('pasted tasks find their resources by name, and lose those that the plan lacks', () => {
  const p = plan([step('A', 3, { ...uses('R2'), production: output({ crew_id: 'R1' }) }), step('B', 3)]);
  const clip = B.tasksToClipboard(p.steps, new Set(['A', 'B']), p);
  const paste = (target) =>
    B.pasteSteps([], B.tasksFromClipboard(clip.tasks, target), new Set(), new Set(), undefined, target);
  const same = paste(p);
  assert.equal(same.incomplete, 0);
  assert.deepEqual(same.steps[0].assignments, p.steps[0].assignments);
  assert.equal(same.steps[0].production.crew_id, 'R1');
  const other = paste({ resources: [{ ...resources[1], id: 'R1' }] });
  assert.deepEqual(other.steps[0].assignments, [{ resource_id: 'R1', units: 1 }], 'the crane has another id there');
  assert.equal(other.steps[0].production.crew_id, undefined, 'and R1 is not the crew');
  assert.equal(other.incomplete, 1);
  assert.equal(paste({}).steps[0].assignments, undefined);
});

test('deleting a resource takes it from its tasks, and one undo brings all back', () => {
  const store = createSchedule4dStore();
  store.hydrate(plan([step('A', 3, { ...uses('R2'), production: output({ crew_id: 'R1' }) }), step('B', 3, uses('R1'))]));
  const now = () => store.getState().schedule;
  const before = JSON.stringify(now());
  store.setResources([resources[1]]);
  assert.equal(now().steps[0].production.crew_id, undefined);
  assert.equal(now().steps[0].production.crews, 2);
  assert.deepEqual(now().steps[0].assignments, [{ resource_id: 'R2', units: 1 }]);
  assert.equal(now().steps[1].assignments, undefined);
  store.undo();
  assert.equal(JSON.stringify(now()), before);
});

test('the filter leaves the tasks that lack something, and the column says what each uses', () => {
  const resolved = S.resolveScheduleDates(plan([step('A', 3, uses('R2')), step('B', 3, uses('R2')), step('C', 3, uses('R1', 0.5))]));
  const ctx = { schedule: resolved.schedule, stepMatchCounts: {}, today: '2026-01-01', overloaded: overloadedSteps(resolved) };
  const only = { ...V.NO_FILTER, overloadedOnly: true };
  assert.equal(V.isFiltering(only), true);
  assert.deepEqual([...V.filterSteps(only, ctx)], ['A', 'B']);
  assert.equal(V.resourcesText(resolved.schedule, resolved.schedule.steps[2]), 'Encofradores ×0.5');
  assert.equal(V.resourcesText(resolved.schedule, step('D', 1)), undefined);
});

console.log(`${passed} passed${process.exitCode ? ', some failed' : ''}`);
