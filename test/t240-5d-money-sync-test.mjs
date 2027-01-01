// Money and data of the 5D panels: certifications, comparison, baselines, typed amounts, and two tabs at once.
// One case for each bug found. Run: node --experimental-strip-types test/t240-5d-money-sync-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const C = await import('../src/domain/cost/certification.ts');
const { changesBetween, everyChange, withChanges } = await import('../src/domain/cost/certificationSync.ts');
const { compareBudgetWithModel } = await import('../src/domain/cost/compareQuantities.ts');
const { costLinks } = await import('../src/domain/cost/costLinks.ts');
const { buildCostColorScheme } = await import('../src/ui/viewer/costColors.ts');
const { allocateCost, withShare } = await import('../src/domain/cost/costTasks.ts');
const { parseAmount, formatShare } = await import('../src/ui/components/cost/costFormat.ts');
const E = await import('../src/domain/schedule4d/earnedValue.ts');
const T = await import('../src/domain/schedule4d/tracking.ts');
const X = await import('../src/domain/schedule4d/exchange.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { createMemorySessionBackend, createSessionPersistence } = await import('../src/infrastructure/storage/sessionDb.ts');
const { clearSessionAndReset, startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { createWorkspaceStore } = await import('../src/ui/stores/workspaceStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** What takes a while, without a fixed time that a busy computer would break. */
async function until(what, name) {
  for (let i = 0; i < 400; i++) {
    if (await what()) return;
    await wait(5);
  }
  assert.fail(`never: ${name}`);
}

const GUIDS = ['0aaaaaaaaaaaaaaaaaaaa1', '0aaaaaaaaaaaaaaaaaaaa2', '0aaaaaaaaaaaaaaaaaaaa3'];
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const bc3 = ({ title = 'Obra', code = 'R', price = 10, items = ['P', 'Q'], factor = 1, lines = '' } = {}) =>
  latin(
    `~V|x|FIEBDC-3/2020|p||ANSI||2|\n~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|\n~C|${code}##||${title}|0|\n~D|${code}##|A#\\1\\1\\|\n~C|A#||a|\n` +
      `~D|A#|${items.map((i) => `${i}\\${factor}\\100\\`).join('')}|\n` +
      items.map((i) => `~C|${i}|m2|${i}|${price}|\n`).join('') +
      lines
  );
const open = (options) => readBudget(bc3(options)).value;
const cert = (number, quantities, date = '2026-03-31') => ({ number, date, quantities });

await test('typed amounts: Spanish and English, never a thousand times more', () => {
  const es = (text) => parseAmount(text, 'es-ES');
  for (const [text, want] of [
    ['0.500', 0.5], ['1234.567', 1234.567], ['1.250', 1250], ['1.234.567,8', 1234567.8], ['1,234.56', 1234.56],
    ['1250,50 USD', 1250.5], [',5', 0.5], ['-1.250,5', -1250.5], ['12,50 €', 12.5], ['1,250', 1.25], ['0', 0],
    ['1.23.456,78', null], ['1..2,5', null], ['1.2.3', null], ['12.50.00', null], ['1,2,3', null], ['--1', null], ['', null], ['abc', null]
  ]) assert.equal(es(text), want, text);
  assert.equal(parseAmount('1,250', 'en-GB'), 1250);
  assert.equal(parseAmount('0,500', 'en-GB'), 0.5);
  assert.ok(!/^[-−]/.test(formatShare(-0.0001, 100)));
});

await test('certifications: dates, repeated numbers, proposal and export', () => {
  assert.equal(C.bc3DateToIso('31032026'), '2026-03-31');
  assert.deepEqual(C.cleanCertifications([cert(2, {}), cert(1, {}), cert(2, {})]).map((c) => c.number), [1, 2]);
  const { budget, amounts } = open();
  const cert1 = cert(1, { 'A/P': 40 });
  assert.equal(C.certifiedPem(budget, amounts, cert1), 400);
  const steps = [{ id: 'T', percent_complete: 50, cost_links: [{ item_id: 'A/P', share: 0.5 }] }];
  const proposed = C.proposeCertificationFromProgress(budget, allocateCost(budget, amounts, steps), steps, {
    number: 1, date: '2026-04-30', current: { 'A/P': 60, 'A/Q': 7 }
  });
  assert.equal(proposed.quantities['A/P'], 60, 'half of it is not in the plan: what was written stays');
  assert.equal(proposed.quantities['A/Q'], 7);
  const written = C.exportCertificationBc3(budget, amounts, cert1, { budgetName: 'x' });
  const back = readBudget(written.bytes).value;
  assert.equal(back.amounts.pem, 400);
  assert.deepEqual(C.matchCertification(back.budget, budget).certification.quantities['A/P'], 40);
});

await test('comparison: without the waste factor, which is told apart; deductions and other lines', () => {
  const line = (item, rows) => `~M|A#\\${item}|1\\1\\|${rows.reduce((s, r) => s + r[1], 0)}|${rows.map(([about, n]) => `\\${about}\\${n}\\\\\\\\`).join('')}|\n`;
  const { budget, amounts } = open({ items: ['P'], factor: 1.05, lines: line('P', [[`#${GUIDS[0]}`, 90], ['by hand', 10]]) });
  const compare = (model) => compareBudgetWithModel(budget, amounts, model).rows[0];
  const same = compare(new Map([[GUIDS[0], { usableArea: 90 }]]));
  assert.deepEqual([same.status, same.budgetQuantity, same.factor, same.outsideQuantity], ['match', 90, 1.05, 10]);
  const more = compare(new Map([[GUIDS[0], { usableArea: 100 }]]));
  assert.equal(more.status, 'differs');
  assert.equal(more.delta, 10);
  assert.ok(Math.abs(more.amountDelta - 105) < 0.011, `the money does have the factor: ${more.amountDelta}`);
  assert.equal(compare(new Map()).modelQuantity, null, 'an element that is missing gives no figure');

  // Half of the elements is not half of the work: it used to say that the budget measured two faces.
  const two = open({ items: ['P'], lines: line('P', [[`#${GUIDS[0]}`, 5], [`#${GUIDS[1]}`, 5]]) });
  const half = (other) => compareBudgetWithModel(two.budget, two.amounts, new Map([[GUIDS[0], { usableArea: 5 }], ...other])).rows[0];
  for (const row of [half([]), half([[GUIDS[1], {}]])]) {
    assert.deepEqual([row.budgetQuantity, row.modelQuantity, row.amountDelta], [10, null, null]);
    assert.ok(['missing-in-model', 'unmeasured'].includes(row.status), row.status);
  }
});

await test('elements by property: in the comparison and the colours, and counted once in the legend', () => {
  const read = open({ items: ['P'], lines: `~M|A#\\P|1\\1\\|90|\\#${GUIDS[0]}\\90\\\\\\\\|\n` });
  const links = costLinks(read.budget, read.amounts);
  // The model was exported again: its GUIDs are new, and the BC3 property still names the item.
  const byItem = new Map([['A/P', [GUIDS[1]]]]);
  const row = compareBudgetWithModel(read.budget, read.amounts, new Map([[GUIDS[1], { usableArea: 90 }]]), { extraGuidsByItemId: byItem }).rows[0];
  assert.equal(row.status, 'match');
  const element = (modelId, more = {}) => ({ modelId, expressId: 1, globalId: GUIDS[1], ...more });
  const { legend } = buildCostColorScheme({
    elements: [element('m'), element('n', { uncounted: true })], budget: read.budget, amounts: read.amounts, links, extraGuidsByItemId: byItem
  });
  assert.equal(legend.reduce((sum, l) => sum + (l.count ?? 0), 0), 1);
  assert.equal(legend.filter((l) => l.count).length, 1);
});

await test('shares: an imported plan above the whole keeps its links', () => {
  const steps = [{ id: 'S', cost_links: [{ item_id: 'P', share: 0.8 }] }, { id: 'T', cost_links: [{ item_id: 'P', share: 0.6 }] }];
  assert.deepEqual(withShare(steps, 'P', 'T', 0.6).get('T'), [{ item_id: 'P', share: 0.6 }]);
  assert.deepEqual(withShare(steps, 'P', 'T', 0.9).get('T'), [{ item_id: 'P', share: 0.6 }]);
  assert.deepEqual(withShare(steps, 'P', 'T', 0).get('T'), []);
});

const WEEK = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: [] };
const step = (id, start_date, duration_days, more = {}) => ({
  id, name: id, phase: 'F', kind: 'construct', start_date, end_date: start_date, duration_days, predecessors: [], depends_on: [], lag_days: 0, links: [], ifc_guids: [], ...more
});
const plan = (steps, more = {}) =>
  resolveScheduleDates({ version: '1', project_name: 'p', start_date: '2026-03-02', calendar: WEEK, steps, ...more }).schedule;
const costs = (byStep, currency = 'EUR') => ({ currency, decimals: 2, byStep, linked: 0, unlinked: 0 });
const saved = (schedule, c) => ({ ...schedule, ...T.addBaseline(schedule, '2026-03-01', c) });

await test('earned value: a holiday added later does not change what was planned', () => {
  const p = saved(plan([step('A', '2026-03-02', 4)], { status_date: '2026-03-03' }), costs({ A: 400 }));
  const before = E.earnedValue(p, null).planned;
  assert.equal(before, 200);
  const holiday = { ...p, calendar: { ...WEEK, holidays: ['2026-03-03'] } };
  assert.equal(E.earnedValue(holiday, null).planned, 200);
  // A baseline from before this kept no calendar: it goes with the one of now, as it did.
  const { work: _, ...older } = p.baseline;
  assert.equal(Math.round(E.earnedValue({ ...holiday, baseline: older }, null).planned), 133, 'one day of three');
});

await test('earned value: what was spent outside the baseline counts, and earns nothing', () => {
  let p = saved(plan([step('A', '2026-03-02', 4)], { status_date: '2026-03-05' }), costs({ A: 400 }));
  p = { ...p, steps: [{ ...p.steps[0], percent_complete: 100, actual_cost: 400 }, step('N', '2026-03-02', 2, { actual_cost: 100 })] };
  const value = E.earnedValue(p, costs({ A: 400, N: 80 }));
  assert.deepEqual([value.earned, value.actual.cost, value.outside], [400, 500, 1]);
  assert.equal(value.actual.cpi, 0.8);
});

await test('baseline: a budget with nothing linked freezes no costs', () => {
  const first = saved(plan([step('A', '2026-03-02', 4)]), costs({ A: 400 }));
  assert.equal(E.hasFrozenCosts(first.baseline), true);
  assert.equal(E.hasFrozenCosts(saved(first, costs({})).baseline), false);
  assert.equal(E.linkedCosts(costs({})), null);
});

await test('MS Project: the cost of a deleted task of the baseline comes back', () => {
  let p = saved(plan([step('A', '2026-03-02', 4), step('B', '2026-03-02', 2)]), costs({ A: 400, B: 150 }));
  p = { ...p, steps: p.steps.filter((s) => s.id === 'A') };
  const back = X.parseMsProjectXml(X.exportMsProjectXml(p));
  assert.deepEqual([back.baseline.steps.A?.cost, back.baseline.steps.B?.cost], [400, 150]);
  assert.equal(back.baseline.currency, 'EUR');
});

const inline = async (b, charset) => readBudget(b, charset);
const file = (name, options) => {
  const content = bc3(options);
  return Object.assign(new Blob([content]), { name });
};

await test('store: certifications go on only with the same project; otherwise the user decides', async () => {
  const store = createBudgetStore(inline);
  const state = () => store.getState();
  await store.open(file('v1.bc3'));
  store.putCertification(cert(1, { 'A/P': 40 }));

  await store.open(file('v2.bc3', { price: 12 }));
  assert.equal(state().certifications.length, 1);
  assert.deepEqual(state().replaced, { kept: true, adoptable: false, before: 400, now: 480 }, 'and the change of price is told');

  await store.open(file('other.bc3', { title: 'Otra obra' }));
  assert.equal(state().certifications.length, 0, 'the same codes are not the same project');
  assert.deepEqual([state().replaced.kept, state().replaced.adoptable], [false, true]);
  store.adoptCertifications();
  assert.equal(state().certifications.length, 1);
  assert.equal(state().replaced.kept, true);

  await store.open(file('strange.bc3', { title: 'Third', items: ['Z'] }));
  assert.deepEqual([state().certifications.length, state().replaced.adoptable], [0, false]);
  store.forget();
  assert.deepEqual([state().source, state().undo], [null, null], 'clearing leaves nothing behind');
});

await test('store: a budget that cannot be read again does not take its certifications with it', async () => {
  const store = createBudgetStore(async (b, charset) => (b.length < 20 ? { ok: false, notBc3: true } : readBudget(b, charset)));
  await store.hydrate({ name: 'lost.bc3', file: new Blob(['broken']), charset: null }, [cert(1, { 'A/P': 40 })]);
  await store.open(file('new.bc3'));
  assert.deepEqual([store.getState().undo?.certifications.length, store.getState().replaced.adoptable], [1, true]);
});

await test('store: a date typed digit by digit is one step to undo', async () => {
  const store = createBudgetStore(inline);
  await store.open(file('a.bc3'));
  store.putCertification(cert(1, {}));
  const { quantities } = store.getState().certifications[0];
  const before = store.getState().history.length;
  for (const date of ['2026-04-01', '2026-04-03', '2026-04-30']) store.putCertification({ number: 1, date, quantities }, 1);
  assert.equal(store.getState().history.length, before + 1);
});

await test('two lists of changes: both tabs end the same, whatever the order', () => {
  const clocks = [new Map(), new Map()];
  const base = [cert(1, { p: 1 })];
  const here = [{ ...base[0], quantities: { p: 2 } }];
  const there = [...base, cert(2, { p: 5 })];
  const a = changesBetween(base, here, clocks[0]);
  const b = changesBetween(base, there, clocks[1]);
  const first = withChanges(here, b, clocks[0]);
  assert.deepEqual(first, withChanges(there, a, clocks[1]));
  assert.equal(first.length, 2);
  assert.equal(withChanges(first, a, clocks[0]), first, 'a change that is known changes nothing');
  // One that was removed does not come back from a tab that had it.
  const removed = [first[0]];
  changesBetween(first, removed, clocks[0]);
  assert.equal(withChanges(removed, everyChange(first, clocks[1]), clocks[0]), removed);
});

/** The channel of the browser, between the tabs of a test. */
function browser() {
  const tabs = new Set();
  const backend = createMemorySessionBackend();
  return {
    backend,
    stored: () => createSessionPersistence(backend).loadBudget(),
    tab(silent = false) {
      const me = { hear: null };
      tabs.add(me);
      const channel = {
        post: (message) => {
          const copy = structuredClone(message);
          if (!silent) for (const other of tabs) if (other !== me) setTimeout(() => tabs.has(other) && other.hear?.(copy), 0);
        },
        listen: (hear) => (me.hear = silent ? null : hear),
        close: () => tabs.delete(me)
      };
      const persistence = createSessionPersistence(backend);
      const budget = createBudgetStore(inline);
      const stores = { views: createViewsStore(), bcf: createBcfStore(), clash: createClashStore(), workspace: createWorkspaceStore(), budget };
      const stop = startSessionSync(persistence, stores, 5, channel);
      return { budget, persistence, stores, stop, numbers: () => budget.getState().certifications.map((c) => c.number) };
    }
  };
}

await test('two tabs with the same budget share what is certified, and nothing is lost', async () => {
  const web = browser();
  const a = web.tab();
  await a.budget.open(file('a.bc3'));
  a.budget.putCertification(cert(1, { 'A/P': 10 }));
  await until(async () => (await web.stored())?.certifications?.length === 1, 'saved');
  const b = web.tab();
  await until(() => b.numbers().length === 1, 'the second tab opens it');
  b.budget.putCertification(cert(2, { 'A/P': 20 }, '2026-04-30'));
  await until(() => a.numbers().length === 2, 'the first one gets it');
  a.budget.putCertification(cert(1, { 'A/P': 15 }), 1);
  await until(() => b.budget.getState().certifications[0].quantities['A/P'] === 15, 'and the other way round');
  a.budget.removeCertification(2);
  await until(() => b.numbers().join() === '1', 'removing too');
  await until(async () => (await web.stored())?.certifications?.map((c) => c.quantities['A/P']).join() === '15', 'what is kept');
  a.stop();
  b.stop();
});

await test('what is certified just after opening reaches the other tab, and is not told as removed', async () => {
  const web = browser();
  const a = web.tab();
  const b = web.tab();
  await a.budget.open(file('a.bc3'));
  await b.budget.open(file('a.bc3'));
  // Before the second one has had the time to say what it has.
  b.budget.putCertification(cert(1, { 'A/P': 10 }));
  await until(() => a.numbers().length === 1, 'the first one gets it');
  await until(async () => (await web.stored())?.certifications?.length === 1, 'it is kept');
  a.stop();
  b.stop();
});

await test('two tabs that cannot talk still do not undo each other on saving', async () => {
  const web = browser();
  const a = web.tab(true);
  await a.budget.open(file('a.bc3'));
  a.budget.putCertification(cert(1, { 'A/P': 10 }));
  await until(async () => (await web.stored())?.certifications?.length === 1, 'saved');
  const b = web.tab(true);
  await until(() => b.numbers().length === 1, 'opened');
  b.budget.putCertification(cert(2, { 'A/P': 20 }));
  await until(async () => (await web.stored())?.certifications?.length === 2, 'saved by the second');
  a.budget.putCertification(cert(3, { 'A/P': 30 }));
  await until(async () => (await web.stored())?.certifications?.length === 3, 'all three');
  assert.deepEqual(a.numbers(), [1, 2, 3]);
  a.stop();
  b.stop();
});

await test('two tabs with different budgets: neither is touched, and the one not kept says so', async () => {
  const web = browser();
  const a = web.tab();
  await a.budget.open(file('a.bc3'));
  a.budget.putCertification(cert(1, { 'A/P': 10 }));
  await until(async () => (await web.stored())?.name === 'a.bc3', 'a saved');
  const b = web.tab();
  await until(() => b.budget.getState().source, 'b starts with it');
  await b.budget.open(file('b.bc3', { title: 'Otra' }));
  await until(() => a.budget.getState().elsewhere === 'b.bc3', 'a is told');
  assert.deepEqual([a.numbers().join(), b.numbers().join()], ['1', '']);
  // Closing it there leaves what is open here for the next session.
  b.budget.close();
  await until(async () => (await web.stored())?.name === 'a.bc3', 'a is kept again');
  await until(() => a.budget.getState().elsewhere === null, 'and says no more');
  a.stop();
  b.stop();
});

await test('session: clearing leaves no budget to go back to; one closed while loading stays closed', async () => {
  const web = browser();
  const a = web.tab();
  await a.budget.open(file('a.bc3'));
  a.budget.putCertification(cert(1, { 'A/P': 10 }));
  await until(async () => (await web.stored())?.certifications?.length === 1, 'saved');
  assert.equal((await a.persistence.getSummary()).hasWork, true);
  await clearSessionAndReset(a.persistence, a.stores);
  await wait(30);
  assert.deepEqual([await web.stored(), a.budget.getState().undo], [null, null]);

  await a.budget.open(file('old.bc3'));
  await until(async () => (await web.stored())?.name === 'old.bc3', 'saved');
  a.stop();
  const b = web.tab();
  await b.budget.open(file('new.bc3'));
  b.budget.close();
  await until(async () => (await web.stored()) === null, 'the old one does not come back');
  assert.equal(b.budget.getState().source, null);
  b.stop();
});

console.log(`t240: ${passed} passed`);
