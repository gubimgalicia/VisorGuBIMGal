// Filters, sorting and columns of the Gantt table (`ganttView.ts`) and the rows they produce.
// Run: node --experimental-strip-types test/t199-gantt-view-test.mjs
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


const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { makeBaseline } = await import('../src/domain/schedule4d/tracking.ts');
const V = await import('../src/ui/components/gantt/ganttView.ts');
const L = await import('../src/ui/components/gantt/ganttLayout.ts');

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

const step = (id, start, days, extra = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: days, start_date: start, end_date: start,
  depends_on: [], lag_days: 0, ifc_guids: [], ...extra
});
const context = (steps, extra = {}, counts = {}) => {
  const r = resolveScheduleDates({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps, ...extra });
  return { schedule: r.schedule, cpmByStepId: r.cpmByStepId, stepMatchCounts: counts, today: '2026-01-10' };
};
const ids = (filter, ctx) => {
  const found = V.filterSteps({ ...V.NO_FILTER, ...filter }, ctx);
  return found && [...found];
};
const fs = (pred_id) => ({ pred_id, type: 'FS', lag_days: 0 });

test('search ignores case and accents, needs every word, and looks at name, group, id and notes', () => {
  const ctx = context([
    step('A1', '2026-01-05', 5, { name: 'Hormigón de zapatas', phase: 'Torre A / Cimentación' }),
    step('A2', '2026-01-05', 5, { name: 'Pilares', phase: 'Torre A / Planta 1', notes: 'HORMIGÓN HA-30' }),
    step('B1', '2026-01-05', 5, { name: 'Pilares', phase: 'Torre B' })
  ]);
  assert.equal(ids({}, ctx), undefined, 'no filter');
  assert.equal(ids({ text: '   ' }, ctx), undefined);
  assert.deepEqual(ids({ text: 'hormigon' }, ctx), ['A1', 'A2']);
  assert.deepEqual(ids({ text: 'pilares planta' }, ctx), ['A2']);
  assert.deepEqual(ids({ text: 'b1' }, ctx), ['B1']);
  assert.deepEqual(ids({ text: 'nada' }, ctx), []);
});

test('status, critical, unlinked and look-ahead filters, alone and together', () => {
  const plan = [
    step('done', '2026-01-05', 3, { actual_start: '2026-01-05', actual_finish: '2026-01-07', percent_complete: 100 }),
    step('doing', '2026-01-05', 10, { actual_start: '2026-01-06', percent_complete: 50 }),
    step('due', '2026-01-08', 2),
    step('next', '2026-01-20', 3),
    step('far', '2026-03-01', 30)
  ];
  const ctx = context(plan, { status_date: '2026-01-10' }, { done: 4, far: 1 });
  assert.deepEqual(ids({ status: 'finished' }, ctx), ['done']);
  assert.deepEqual(ids({ status: 'in-progress' }, ctx), ['doing']);
  assert.deepEqual(ids({ status: 'not-started' }, ctx), ['due', 'next', 'far']);
  assert.deepEqual(ids({ status: 'late' }, ctx), ['due'], 'should have started');
  assert.deepEqual(ids({ criticalOnly: true }, ctx), ['far']);
  assert.deepEqual(ids({ unlinkedOnly: true }, ctx), ['doing', 'due', 'next']);
  assert.deepEqual(ids({ weeks: 2 }, ctx), ['doing', 'next'], 'the 11th to the 24th');
  assert.deepEqual(ids({ weeks: 2, status: 'not-started' }, ctx), ['next']);

  const milestone = context([step('m', '2026-01-10', 0), step('edge', '2026-01-24', 1), step('last', '2026-01-23', 1)]);
  assert.deepEqual(ids({ weeks: 2 }, milestone), ['m', 'last'], 'from today, without a status date');

  const late = context([step('x', '2026-01-05', 5, { deadline: '2026-01-07' }), step('y', '2026-01-05', 5)]);
  assert.deepEqual(ids({ status: 'late' }, late), ['x'], 'misses its deadline');
  const baseline = makeBaseline(late.schedule, '2026-01-01');
  const slipped = context([step('y', '2026-01-06', 5)], { baseline });
  assert.deepEqual(ids({ status: 'late' }, slipped), ['y'], 'behind the baseline');
});

test('filtered rows keep groups, outline numbers and group totals of the whole plan', () => {
  const { schedule } = context([
    step('a', '2026-01-05', 5, { phase: 'T / F1' }),
    step('b', '2026-01-10', 5, { phase: 'T / F2' }),
    step('c', '2026-01-20', 5, { phase: 'T / F2', links: [fs('b')] }),
    step('d', '2026-01-05', 5, { phase: 'U' })
  ]);
  const rows = L.flattenRows(schedule.steps, new Set(), { visible: new Set(['c']) });
  assert.deepEqual(rows.map((r) => [r.index, r.code]), [[0, '1'], [1, '1.2'], [2, '1.2.2']]);
  assert.deepEqual([rows[0].stepIds, rows[0].start_date], [['a', 'b', 'c'], '2026-01-05']);
  assert.deepEqual(L.flattenRows(schedule.steps, new Set(), { visible: new Set() }), []);
  assert.deepEqual(L.flattenRows(schedule.steps, new Set(), {}), L.flattenRows(schedule.steps, new Set()));
});

test('sorting orders tasks inside their group, empty values last, and cycles back to the plan', () => {
  const ctx = context([
    step('t10', '2026-01-07', 1, { deadline: '2026-02-01' }),
    step('t2', '2026-01-05', 9),
    step('sub', '2026-01-01', 1, { phase: 'P / Q' }),
    step('Árbol', '2026-01-06', 4, { deadline: '2026-01-15' })
  ]);
  const order = (key, descending = false) =>
    L.flattenRows(ctx.schedule.steps, new Set(), { compare: V.compareSteps({ key, descending }, ctx, 'es') })
      .filter((r) => r.kind === 'task')
      .map((r) => r.step.id);
  assert.deepEqual(order('name'), ['Árbol', 't2', 't10', 'sub'], 'numbers as numbers, subgroups after');
  assert.deepEqual(order('start'), ['t2', 'Árbol', 't10', 'sub']);
  assert.deepEqual(order('duration', true), ['t2', 'Árbol', 't10', 'sub']);
  assert.deepEqual(order('deadline'), ['Árbol', 't10', 't2', 'sub']);
  assert.deepEqual(order('deadline', true), ['t10', 'Árbol', 't2', 'sub'], 'empty stays last');
  assert.equal(V.compareSteps(null, ctx), undefined);
  assert.deepEqual(ctx.schedule.steps.map((s) => s.id), ['t10', 't2', 'sub', 'Árbol'], 'the plan is untouched');

  const up = V.nextSort(null, 'start');
  const down = V.nextSort(up, 'start');
  assert.deepEqual([up.descending, down.descending, V.nextSort(down, 'start')], [false, true, null]);
  assert.deepEqual(V.nextSort(down, 'name'), { key: 'name', descending: false });
});

test('columns: saved lists are cleaned, and baseline columns wait for a baseline', () => {
  assert.deepEqual(V.cleanColumns(null), [...V.DEFAULT_COLUMNS]);
  assert.deepEqual(V.cleanColumns(['count', 'gone', 'start', 'start', 7]), ['start', 'count']);
  assert.deepEqual(V.cleanColumns([]), [], 'only the names');
  const data = (baseline, costs = false, frozenCosts = false) => ({ baseline, costs, frozenCosts });
  assert.deepEqual(V.shownColumns(['start', 'variance', 'baselineFinish'], data(false)), ['start']);
  assert.deepEqual(V.shownColumns(['start', 'variance'], data(true)), ['start', 'variance']);
  const money = ['cost', 'earned', 'actualCost'];
  assert.deepEqual(V.shownColumns(money, data(true)), [], 'no budget');
  assert.deepEqual(V.shownColumns(money, data(false, true)), ['cost', 'actualCost']);
  assert.deepEqual(V.shownColumns(money, data(true, false, true)), ['earned', 'actualCost'], 'budget closed');
});

test('predecessors are written with outline numbers', () => {
  const { schedule } = context([
    step('a', '2026-01-05', 5, { phase: 'T / F1' }),
    step('b', '2026-01-05', 5, { phase: 'T' }),
    step('c', '2026-01-05', 5, {
      phase: 'U',
      links: [fs('a'), { pred_id: 'b', type: 'SS', lag_days: 2 }, { pred_id: 'b', type: 'FF', lag_days: 0 }, { pred_id: 'z', type: 'FS', lag_days: -1 }]
    })
  ]);
  assert.equal(V.predecessorsText(schedule.steps[2], V.stepCodes(schedule.steps)), '1.1.1; 1.2SS+2; 1.2FF; ?zFS−1');
});

console.log(`t199-gantt-view-test: ${passed} passed`);
