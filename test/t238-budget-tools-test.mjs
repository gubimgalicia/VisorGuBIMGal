// Gemini's modules joined to the budget (docs/21, B13): certifications in the store and the session, proposals,
// and the curve against the cost shown while the plan plays.
// Run: node --experimental-strip-types test/t238-budget-tools-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const C = await import('../src/domain/cost/certification.ts');
const { allocateCost } = await import('../src/domain/cost/costTasks.ts');
const { costCurve, plannedCostAt } = await import('../src/domain/cost/costSchedule.ts');
const { costMeter } = await import('../src/domain/schedule4d/earnedValue.ts');
const { addDaysIso, resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { sanitizeBudgetPayload, SESSION_SCHEMA_VERSION: version } = await import('../src/infrastructure/storage/sessionDb.ts');
const { modelQuantities, proposal } = await import('../src/ui/components/cost/budgetTools.ts');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const bytes = new Uint8Array(readFileSync(path.join(HERE, 'fixtures/generated/building-5d.bc3')));
const example = readBudget(bytes).value;
const other = readBudget(new TextEncoder().encode('~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||Otro|0|~D|R##|1#\\1\\1\\|~C|1#||Uno|0|~D|1#|Z\\1\\9\\|~C|Z|m|Zanja|2|')).value;
const file = (name, content = bytes) => ({ name, arrayBuffer: async () => content.slice().buffer });
const cert = (number, quantities, date = '2027-01-31') => ({ number, date, quantities });

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

await test('all of a budget certified is the budget, also in the real files, and it survives its own BC3', () => {
  const dir = path.join(HERE, 'models/bc3');
  const real = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.bc3')).map((f) => path.join(dir, f)) : [];
  const budgets = [example, ...real.map((f) => readBudget(new Uint8Array(readFileSync(f))).value)];
  for (const { budget, amounts } of budgets) {
    const all = cert(1, Object.fromEntries(leavesOf(budget.root).map((i) => [i.id, i.quantity])));
    assert.equal(C.evaluateCertification(budget, amounts, all).cumulativePem, amounts.pem, budget.header.title);
    const back = C.importCertificationBc3(C.exportCertificationBc3(budget, amounts, all).bytes, budget);
    assert.equal(C.evaluateCertification(budget, amounts, back.certification).cumulativePem, amounts.pem, 'back from the file');
    const again = readBudget(writeBc3(budget).bytes).value;
    assert.deepEqual(leavesOf(again.budget.root).map((i) => i.quantity), leavesOf(budget.root).map((i) => i.quantity), 'written');
  }
});

await test('deductions have negative quantities, and a proposal does not go back on them', () => {
  const source = '~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||T|0|~D|R##|1#\\1\\1\\|~C|1#||Uno|0|~D|1#|A\\1\\-10\\|~C|A|m|Abono|2|';
  const { budget, amounts } = readBudget(new TextEncoder().encode(source)).value;
  const steps = [{ id: 'T', percent_complete: 50, cost_links: [{ item_id: '1/A', share: 1 }] }];
  const allocation = allocateCost(budget, amounts, steps);
  const propose = (previous) => C.proposeCertificationFromProgress(budget, allocation, steps, { number: 2, date: '2027-01-31', previous });
  assert.equal(propose(null).quantities['1/A'], -5);
  assert.equal(propose(cert(1, { '1/A': -8 })).quantities['1/A'], -8);
});

await test('a proposal leaves what was written by hand in items without a task', () => {
  const [a, b] = leavesOf(example.budget.root);
  const steps = [{ id: 'T', percent_complete: 50, cost_links: [{ item_id: a.id, share: 1 }] }];
  const allocation = allocateCost(example.budget, example.amounts, steps);
  const next = proposal(example, allocation, { steps }, cert(1, { [a.id]: 0.1, [b.id]: 3 }), null);
  assert.deepEqual([next.number, next.date, next.quantities[b.id]], [1, '2027-01-31', 3]);
  assert.ok(Math.abs(next.quantities[a.id] - a.quantity / 2) < 0.01);
});

await test('200 random plans: the curve and the cost while playing agree every day', () => {
  let seed = 11;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 200; round++) {
    const own = { id: 'C', name: 'C', mode: 'workdays', workdays: [1 + random(3), 6], holidays: ['2026-03-07'] };
    const steps = Array.from({ length: 5 }, (_, i) => ({
      id: `S${i}`, name: 'x', phase: '', kind: 'construct', start_date: addDaysIso('2026-03-02', random(30)), end_date: '2026-03-02',
      duration_days: random(12), predecessors: [], ifc_guids: [], ...(random(2) ? { calendar_id: 'C' } : {})
    }));
    const resolved = resolveScheduleDates({
      version: '1', project_name: 'p', start_date: '2026-03-02', calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: [] }, calendars: [own], steps
    });
    const byStep = Object.fromEntries(steps.map((s) => [s.id, random(500000) / 100]));
    const linked = Object.values(byStep).reduce((x, y) => x + y, 0);
    const curve = costCurve(resolved, { byStep: new Map(Object.entries(byStep).map(([id, amount]) => [id, [{ amount }]])), linked, unlinked: 0, total: linked });
    const until = costMeter(resolved.schedule, { currency: '', decimals: 2, byStep, linked, unlinked: 0 });
    for (let day = '2026-03-01'; day < '2026-06-01'; day = addDaysIso(day, 1)) {
      assert.ok(Math.abs(plannedCostAt(curve, day) - until(day)) < 0.0101, `round ${round}, ${day}`);
    }
  }
});

await test('a big plan does not stop the page, and nothing is drawn after the last known date', () => {
  const steps = Array.from({ length: 5000 }, (_, i) => ({ id: `S${i}`, start_date: '2026-01-05', end_date: '2028-01-05', duration_days: 500 }));
  const byStep = new Map(steps.map((s) => [s.id, [{ amount: 10 }]]));
  const from = performance.now();
  const curve = costCurve(
    { schedule: { steps, calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: [] } } },
    { byStep, linked: 50000, unlinked: 0, total: 50000 },
    { earnedByDate: [{ date: '2026-03-02', amount: 900 }], certifications: [{ date: '2026-02-27', amount: 700 }] }
  );
  assert.ok(performance.now() - from < 1000);
  assert.equal(curve.points.at(-1).planned, 50000);
  assert.equal(curve.points.filter((p) => p.earned !== undefined).at(-1).date, '2026-03-02');
  assert.equal(curve.points.filter((p) => p.certified !== undefined).at(-1).date, '2026-02-27');
});

await test('store: certifications in order, undone, and not taken away by a wrong file', async () => {
  const store = createBudgetStore(async (content) => ({ ok: true, value: content.length === bytes.length ? example : other }));
  await store.open(file('a.bc3'));
  const [first] = leavesOf(example.budget.root);
  assert.ok(store.putCertification(cert(2, { [first.id]: 1 })));
  assert.ok(store.putCertification(cert(1, {})));
  assert.deepEqual(store.getState().certifications.map((c) => c.number), [1, 2]);
  assert.equal(store.putCertification(cert(2, {}), 1), false, 'a number in use');
  assert.ok(store.putCertification(cert(3, {}), 1));
  store.removeCertification(2);
  assert.deepEqual([store.getState().certifications.length, store.getState().certification], [1, 3]);
  store.undo();
  assert.deepEqual(store.getState().certifications.map((c) => c.number), [2, 3]);

  await store.open(file('a, version 2.bc3'));
  assert.equal(store.getState().certifications.length, 2, 'a new version of the budget keeps them');
  await store.open(file('other.bc3', new Uint8Array(5)));
  assert.deepEqual([store.getState().certifications.length, store.getState().undo.kind], [0, 'budget']);
  store.undo();
  assert.deepEqual([store.getState().source.name, store.getState().certifications.length], ['a, version 2.bc3', 2]);
  store.close();
  assert.equal(store.getState().source, null);
  store.undo();
  assert.equal(store.getState().certifications.length, 2, 'closed by mistake');
});

await test('session: certifications come back, and a damaged one goes alone', () => {
  const good = cert(1, { 'a/b': 2.5 });
  const read = (certifications) =>
    sanitizeBudgetPayload({ version, data: { name: 'x', file: new Blob([bytes]), charset: null, certifications } });
  assert.deepEqual(read([good, null, { number: 0 }, { ...good, number: 2, date: 'x' }]).certifications, [good]);
  assert.deepEqual(read([{ ...good, quantities: { a: 'x', b: 1 } }]).certifications[0].quantities, { b: 1 });
  assert.deepEqual(read(undefined).certifications, [], 'a session from before');
});

await test('an open mesh has no volume to compare with', () => {
  const row = { globalId: 'g', volume: 7, usableArea: 2, qaStatus: 'open-mesh' };
  const found = modelQuantities([row, { ...row, globalId: 'h', qaStatus: 'divergence' }, { ...row, globalId: '' }]);
  assert.deepEqual([found.get('g').volume, found.get('h').volume, found.get('h').doubtfulVolume, found.size], [undefined, 7, true, 2]);
});

console.log(`t238: ${passed} passed`);
