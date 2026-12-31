// Budget items and tasks of the plan (docs/21, B7): automatic links, shares, money not scheduled, storage.
// Run: node --experimental-strip-types test/t233-cost-tasks-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { findItem, budgetRows } = await import('../src/domain/cost/budgetRows.ts');
const { costLinks, leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { allocateCost, proposeCostLinks, withoutStale, withShare } = await import('../src/domain/cost/costTasks.ts');
const { elementsOfSteps, indexElements } = await import('../src/ui/viewer/budgetElements.ts');
const exchange = await import('../src/domain/schedule4d/exchange.ts');
const { pasteSteps } = await import('../src/ui/components/gantt/ganttBulk.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { sanitizeSchedule4dPayload, SESSION_SCHEMA_VERSION: version } = await import('../src/infrastructure/storage/sessionDb.ts');

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/generated');
const text = (name) => readFileSync(path.join(DIR, name), 'utf8');
const { budget, amounts } = readBudget(new Uint8Array(readFileSync(path.join(DIR, 'building-5d.bc3')))).value;
const links = costLinks(budget, amounts);
const expected = JSON.parse(text('building-5d.expected.json'));
const plan = () => exchange.parseScheduleJson(text('building-5d.plan.json'));
const near = (a, b, what = '') => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a}, expected ${b}`);
const NONE = { guids: new Set(), byCode: new Map() };
const own = (steps) => new Map(steps.map((s) => [s.id, new Set(s.ifc_guids)]));
const apply = (steps, changes) => steps.map((s) => (changes.has(s.id) ? { ...s, cost_links: changes.get(s.id) } : s));
const step = (id, ifc_guids = [], cost_links, kind = 'construct') => ({ id, kind, ifc_guids, cost_links });
const adds = (a) => near(a.linked + a.unlinked, a.total, 'linked and unlinked');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

await test('example: every task gets the quantities it builds, and the item without elements stays out', () => {
  const { steps } = plan();
  const { changes, linked, doubtful } = proposeCostLinks(budget, links, steps, own(steps), NONE);
  assert.deepEqual([linked.length, doubtful], [7, []]);
  for (const [id, want] of Object.entries(expected.tasks)) {
    const got = Object.fromEntries((changes.get(id) ?? []).map((l) => [l.item_id.split('/')[1], l.share]));
    assert.deepEqual(Object.keys(got).sort(), Object.keys(want.quantities).sort(), id);
    for (const [code, quantity] of Object.entries(want.quantities)) {
      near(got[code] * Number(expected.items[code].quantity), Number(quantity), `${id} ${code}`);
    }
  }
  const cost = allocateCost(budget, amounts, apply(steps, changes));
  assert.deepEqual([cost.linked, cost.unlinked, cost.total], [24848.91, 1200, 26048.91]);
  assert.deepEqual([...cost.pending], ['04/04.02']);
  near(cost.parts.get('04'), 370 / 1570, 'chapter');
  assert.deepEqual(
    budgetRows(budget, new Set(), '', cost.pending).map((r) => r.item.id),
    ['04', '04/04.02'],
    'only what is left'
  );
  const again = proposeCostLinks(budget, links, apply(steps, changes), own(steps), NONE);
  assert.equal(again.changes.size, 0, 'what is linked does not change');
});

await test('elements of several tasks: the one that builds them, or none', () => {
  const guids = links.guids.get('01/01.01');
  const propose = (steps, open = NONE) => proposeCostLinks(budget, links, steps, own(steps), open);
  const shares = (p, id) => (p.changes.get(id) ?? []).filter((l) => l.item_id === '01/01.01').map((l) => l.share);
  const demolished = propose([step('A', guids), step('B', guids, undefined, 'demolish')]);
  assert.deepEqual([shares(demolished, 'A'), shares(demolished, 'B')], [[1], []]);
  const twice = propose([step('A', guids), step('B', guids.slice(0, 2))]);
  near(shares(twice, 'A')[0], 4 / 6, 'the clear part');
  assert.ok(twice.doubtful.includes('01/01.01'));
  assert.deepEqual(propose([]).linked, []);
});

await test('BC3 property: only when no GUID is in the models, and one task has them all', () => {
  const walls = ['w1', 'w2'];
  const open = { guids: new Set(walls), byCode: new Map([['03.01', walls]]) };
  const propose = (steps, o = open) => proposeCostLinks(budget, links, steps, own(steps), o);
  assert.deepEqual(propose([step('A', walls)]).changes.get('A'), [{ item_id: '03/03.01', share: 1 }]);
  const split = propose([step('A', ['w1']), step('B', ['w2'])]);
  assert.deepEqual([split.changes.size, split.doubtful], [0, ['03/03.01']]);
  const partly = propose([step('A', ['w1'])]);
  assert.deepEqual([partly.changes.size, partly.doubtful], [0, ['03/03.01']]);
  const present = { ...open, guids: new Set([...walls, links.guids.get('03/03.01')[0]]) };
  assert.equal(propose([step('A', walls)], present).changes.size, 0);
});

await test('tasks: their elements by GUID and by what they match in the model', () => {
  const models = new Map([
    ['m', indexElements([{ globalId: 'g1', expressId: 1, properties: { 'X.BC3': '03.01' } }, { globalId: 'g2', expressId: 2, properties: {} }])]
  ]);
  const { byStep, open } = elementsOfSteps([step('A', [' g9 ']), step('B')], { B: { m: [1, 2, 7], gone: [1] } }, models);
  assert.deepEqual([[...byStep.get('A')], [...byStep.get('B')]], [['g9'], ['g1', 'g2']]);
  assert.deepEqual([[...open.guids], open.byCode.get('03.01')], [['g1', 'g2'], ['g1']]);
});

await test('shares by hand: never over the whole, removed with 0, stale links apart', () => {
  let steps = [step('A'), step('B')];
  const set = (id, share) => (steps = apply(steps, withShare(steps, '01/01.01', id, share)));
  set('A', 0.7);
  set('B', 0.7);
  near(steps[1].cost_links[0].share, 0.3, 'what was left');
  set('A', 0.2);
  near(allocateCost(budget, amounts, steps).byItem.get('01/01.01').reduce((s, c) => s + c.share, 0), 0.5);
  set('B', 0);
  assert.deepEqual(steps[1].cost_links, []);
  set('A', NaN);
  assert.deepEqual(steps[0].cost_links, []);
  assert.equal(withShare(steps, '01/01.01', 'none', 1).size, 0);

  const old = [step('A', [], [{ item_id: 'x/y', share: 1 }, { item_id: '01/01.01', share: 1 }]), step('B')];
  assert.equal(allocateCost(budget, amounts, old).stale, 1);
  assert.deepEqual(withoutStale(budget, old), new Map([['A', [{ item_id: '01/01.01', share: 1 }]]]));
  const over = allocateCost(budget, amounts, ['A', 'B', 'C'].map((id) => step(id, [], [{ item_id: '01/01.01', share: 1 }])));
  near(over.linked, 375.32, 'a file that says 300 % counts once');
});

await test('random plans and budgets: linked and unlinked are always the total', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let round = 0; round < 300; round++) {
    let bc3 = '~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||r|0|';
    let root = '';
    for (let c = 0; c < 3; c++) {
      let items = '';
      for (let i = 0; i < 4; i++) {
        items += `${c}.${i}\\1\\${(random() * 90).toFixed(3)}\\`;
        bc3 += `~C|${c}.${i}|m|x|${(random() * 200 - 20).toFixed(2)}|`;
      }
      bc3 += `~C|c${c}#||x|0|~D|c${c}#|${items}|`;
      root += `c${c}#\\1\\1\\`;
    }
    const some = readBudget(new Uint8Array(Buffer.from(`${bc3}~D|R##|${root}|`))).value;
    const leaves = leavesOf(some.budget.root);
    const all = round % 5 === 0;
    const steps = Array.from({ length: 5 }, (_, s) =>
      step(`${s}`, [], leaves.filter(() => all || random() < 0.4).map((l) => ({ item_id: l.id, share: all ? 0.2 : random() || 1 })))
    );
    const cost = allocateCost(some.budget, some.amounts, steps);
    adds(cost);
    assert.equal(cost.total, some.amounts.pem);
    if (all) assert.equal(cost.unlinked, 0);
    const byStep = [...cost.byStep.values()].flat().reduce((sum, c) => sum + c.amount, 0);
    near(Math.round(byStep * 100) / 100, Math.round(cost.linked * 100) / 100, 'by task');
  }
});

await test('the plan keeps them: JSON, MS Project, session, undo; a copied task does not', () => {
  const store = createSchedule4dStore();
  store.setSchedule(plan());
  const { steps } = store.getState().schedule;
  store.setCostLinks(proposeCostLinks(budget, links, steps, own(steps), NONE).changes);
  const { schedule } = store.getState();
  const linksOf = (s) => Object.fromEntries(s.steps.map((x) => [x.name, x.cost_links]));
  const want = linksOf(schedule);
  assert.equal(Object.values(want).filter(Boolean).length, 8);
  assert.deepEqual(linksOf(exchange.parseScheduleJson(exchange.serializeScheduleJson(schedule))), want);
  assert.deepEqual(linksOf(exchange.parseMsProjectXml(exchange.exportMsProjectXml(schedule))), want);
  const session = (s) => sanitizeSchedule4dPayload({ version, data: { schedule: JSON.parse(JSON.stringify(s)) } }).schedule;
  assert.deepEqual(linksOf(session(schedule)), want);
  const dates = (s) => s.steps.map((x) => [x.start_date, x.end_date]);
  assert.deepEqual(dates(schedule), dates(plan()), 'no date moves');
  store.setCostLinks(new Map([['T1', []]]));
  assert.equal(store.getState().schedule.steps[0].cost_links, undefined);
  store.undo();
  assert.deepEqual(linksOf(store.getState().schedule), want);
  store.undo();
  assert.ok(store.getState().schedule.steps.every((s) => !s.cost_links), 'linking is one step');

  const { steps: pasted, added } = pasteSteps(schedule.steps, schedule.steps.slice(0, 1), new Set(), new Set());
  assert.equal(pasted.find((s) => s.id === added[0]).cost_links, undefined);
  const bad = JSON.parse(exchange.serializeScheduleJson(schedule));
  bad.steps[0].cost_links = [{ item_id: 'a', share: 2 }, { item_id: '', share: 1 }, null, { item_id: 'b', share: 0.5 }];
  assert.deepEqual(exchange.parseScheduleJson(JSON.stringify(bad)).steps[0].cost_links, [{ item_id: 'b', share: 0.5 }]);
  assert.deepEqual(session(bad).steps[0].cost_links, [{ item_id: 'b', share: 0.5 }], 'a wrong link does not lose the plan');
});

assert.ok(findItem(budget.root, '01/01.01'));
console.log(`t233: ${passed} passed`);
