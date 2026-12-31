// What is closed stays as it was, whatever happens afterwards to the budget or to the other certifications,
// on screen, on paper, in Excel and in BC3; and a new price costs what was typed.
// Run: node --experimental-strip-types test/t248-closed-certifications-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const C = await import('../src/domain/cost/certification.ts');
const { withChanges } = await import('../src/domain/cost/certificationSync.ts');
const { computeFinalCostForecast, prepareNewPriceClip } = await import('../src/domain/cost/costForecast.ts');
const { buildBudgetExcelSheets } = await import('../src/domain/cost/budgetExcel.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { roundTo } = await import('../src/domain/cost/measurement.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { createBudgetMirror } = await import('../src/ui/components/cost/budgetBridge.ts');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${err.stack.slice(0, 700)}`);
  }
}

const BUILDING = readFileSync(new URL('./fixtures/generated/building-5d.bc3', import.meta.url));
const opened = async (bytes = BUILDING) => {
  const store = createBudgetStore(async (b, charset) => readBudget(b, charset));
  await store.open({ name: 'x.bc3', arrayBuffer: async () => new Uint8Array(bytes).buffer });
  assert.ok(store.getState().read);
  return store;
};
const readOf = (store) => store.getState().read;
const list = (store) => store.getState().certifications;
const close = (store, number, at = '2027-01-31T10:00:00Z') => {
  const { budget, amounts } = readOf(store);
  return store.putCertification(C.closeCertification(budget, amounts, list(store).find((c) => c.number === number), at), number);
};
const summary = (store, number) => {
  const { budget, amounts } = readOf(store);
  const i = list(store).findIndex((c) => c.number === number);
  return C.evaluateCertification(budget, amounts, list(store)[i], list(store)[i - 1] ?? null);
};
const sum = (rows, key) => roundTo(rows.reduce((s, r) => s + r[key], 0), 2);
const ONE = { number: 1, date: '2027-01-20', quantities: { '01/01.01': 4.32, '01/01.02': 270 } };
const PEM = 739.82;

await test('renaming an item or its chapter: the closed certification goes on naming it, and the next one starts from it', async () => {
  const store = await opened();
  store.putCertification(ONE);
  close(store, 1);
  const before = summary(store, 1).rows.find((r) => r.itemId === '01/01.01');
  store.putCertification({ number: 2, date: '2027-02-20', quantities: { ...ONE.quantities } });
  assert.equal(store.edit({ do: 'code', key: '01.01', code: 'EXC' }), null);
  assert.equal(store.edit({ do: 'code', key: '01', code: 'TIERRAS' }), null);
  const one = summary(store, 1);
  assert.equal(one.cumulativePem, PEM);
  assert.equal(sum(one.rows, 'cumulativeAmount'), PEM);
  const row = one.rows.find((r) => r.itemId === 'TIERRAS/EXC');
  assert.deepEqual([row.cumulativeQuantity, row.cumulativeAmount, row.unitPrice], [before.cumulativeQuantity, before.cumulativeAmount, before.unitPrice]);
  assert.equal(summary(store, 2).periodPem, 0);
  assert.ok(summary(store, 2).rows.every((r) => r.periodAmount === 0));
  const mine = list(store)[0];
  store.undoEdit();
  store.undoEdit();
  assert.deepEqual(list(store)[0].quantities, ONE.quantities);
  store.redoEdit();
  store.redoEdit();
  assert.deepEqual(list(store)[0], mine);
});

await test('deleting an item: what was certified of it is still in the list, and another with its code does not take it', async () => {
  const store = await opened();
  store.putCertification(ONE);
  close(store, 1);
  const whole = list(store)[0];
  store.putCertification({ number: 2, date: '2027-02-20', quantities: { ...ONE.quantities } });
  assert.equal(store.edit({ do: 'delete', ids: ['01/01.02'] }), null);
  for (const with_ of ['deleted', 'another in its place']) {
    const one = summary(store, 1);
    assert.equal(sum(one.rows, 'cumulativeAmount'), PEM, with_);
    const gone = one.rows.filter((r) => r.gone);
    assert.equal(gone.length, 1, with_);
    assert.equal(gone[0].code, '01.02');
    assert.equal(gone[0].cumulativeQuantity, 270);
    // The next one has to take it off.
    const two = summary(store, 2);
    assert.equal(two.periodPem, roundTo(-gone[0].cumulativeAmount, 2));
    assert.equal(sum(two.rows, 'periodAmount'), two.periodPem);
    if (with_ === 'deleted') assert.equal(store.edit({ do: 'add', parent: '01', at: 1, chapter: false, code: '01.02', price: 7, quantity: 3 }), null);
  }
  assert.equal(C.nextQuantities(list(store)[0].quantities)['01/01.02'], undefined);
  assert.deepEqual(Object.keys(C.nextQuantities(list(store)[0].quantities)), ['01/01.01']);
  store.undoEdit();
  store.undoEdit();
  assert.equal(list(store)[0], whole);
});

await test('deleted and brought back in another tab: both have the same list', async () => {
  const a = await opened();
  const b = await opened();
  for (const s of [a, b]) s.putCertification(ONE);
  close(a, 1);
  b.receiveCertifications(list(a));
  a.edit({ do: 'delete', ids: ['01/01.02'] });
  assert.ok(b.receiveEdit(a.getState().move));
  assert.deepEqual(list(b), list(a));
  a.undoEdit();
  assert.ok(b.receiveEdit(a.getState().move));
  const clock = new Map([[1, 10]]);
  assert.deepEqual(withChanges(list(b), [{ number: 1, value: list(a)[0], at: 20 }], clock), list(a));
  // Another closing is not the same one.
  const other = { ...list(a)[0], closed: { ...list(a)[0].closed, at: '2028-01-01T00:00:00Z', pem: 1 } };
  assert.equal(withChanges(list(a), [{ number: 1, value: other, at: 30 }], clock)[0].closed.pem, PEM);
});

await test('nothing changes below a closed certification, so its period stays', async () => {
  const store = await opened();
  store.putCertification(ONE);
  store.putCertification({ number: 3, date: '2027-03-20', quantities: { ...ONE.quantities, '02/02.01': 3 } });
  assert.equal(close(store, 3), false, 'the one before is open');
  assert.equal(close(store, 1), true);
  assert.equal(close(store, 3), true);
  const { periodPem } = summary(store, 3);
  const late = { number: 2, date: '2027-02-20', quantities: { '01/01.01': 1 } };
  assert.equal(store.putCertification(late), false);
  store.putCertification({ ...late, number: 4 });
  assert.equal(store.putCertification(late, 4), false);
  store.undoCertification();
  assert.equal(summary(store, 3).periodPem, periodPem);
  assert.deepEqual(list(store).map((c) => c.number), [1, 3]);
});

await test('undoing never brings back an open one below a closed one, and always undoes something', async () => {
  const store = await opened();
  store.putCertification(ONE);
  store.putCertification({ number: 2, date: '2027-02-20', quantities: ONE.quantities });
  store.removeCertification(1);
  close(store, 2);
  const now = list(store);
  store.undoCertification();
  assert.deepEqual(list(store), now);
  assert.equal(store.getState().history.length, 0, 'there was nothing that could be undone');
});

await test('the budget window has the same rules', async () => {
  const store = await opened();
  store.putCertification(ONE);
  close(store, 1);
  store.putCertification({ number: 2, date: '2027-02-20', quantities: {} });
  const mirror = createBudgetMirror({ send: () => {}, read: async (b, c) => readBudget(b, c) });
  mirror.receive({
    kind: 'state', all: true, done: {},
    patch: { key: 'k', source: null, certification: 1, certifications: { numbers: [1, 2], changed: [...list(store)] } }
  });
  const [one, two] = mirror.panel.getState().certifications;
  if (!one) return assert.fail('no certifications in the window');
  assert.equal(mirror.panel.putCertification({ ...one, quantities: {} }, 1), false);
  assert.equal(mirror.panel.putCertification({ ...two, number: 1 }, 2), false);
  assert.equal(mirror.panel.putCertification({ ...two, date: '2027-02-21' }, 2), true);
});

const cellsOf = (row) => row.map((c) => (typeof c === 'object' && c !== null ? c : { value: c }));

await test('paper and Excel have the figures of the day it was closed, though prices and rates are others now', async () => {
  const store = await opened();
  store.putCertification(ONE);
  close(store, 1);
  const { closed } = list(store)[0];
  assert.equal(store.edit({ do: 'price', id: '01/01.01', price: 500 }), null);
  assert.equal(store.edit({ do: 'general', rates: { vat: 7, overhead: 20 } }), null);
  assert.equal(store.edit({ do: 'delete', ids: ['01/01.02'] }), null);
  const { budget, amounts } = readOf(store);
  const text = (n) => new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, useGrouping: 'always' }).format(n);
  const report = budgetReportToSvgPages(budget, amounts, { kind: 'certification', paper: 'A4', orientation: 'portrait', certification: list(store)[0], locale: 'es' });
  const paper = report.pages.join('\n').replace(/<[^>]+>/g, '\n');
  assert.ok(paper.includes(text(closed.pem)));
  assert.ok(paper.includes(text(closed.total)), `total ${text(closed.total)}`);
  assert.ok(paper.includes('01.02'), 'the item that is gone');

  const { sheets } = buildBudgetExcelSheets(budget, amounts, { locale: 'es', certification: list(store)[0] });
  const rows = sheets.at(-1).rows.map(cellsOf);
  const item = rows.find((r) => r[0]?.value === '01.01');
  assert.equal(item[9].value, closed.amounts['01/01.01']);
  assert.equal(item[9].formula, undefined, 'a formula would give it today’s price');
  assert.equal(rows.at(-1)[9].value, closed.total);
  assert.ok(rows.some((r) => r[0]?.value === '01.02' && r[9].value === roundTo(PEM - closed.amounts['01/01.01'], 2)));
});

await test('its BC3 file adds up to what was closed', async () => {
  const store = await opened();
  store.putCertification(ONE);
  close(store, 1);
  const { closed } = list(store)[0];
  store.edit({ do: 'price', id: '01/01.01', price: 500 });
  store.edit({ do: 'general', rates: { indirect: 6, vat: 7 } });
  for (const step of ['another price', 'one is gone']) {
    if (step === 'one is gone') store.edit({ do: 'delete', ids: ['01/01.02'] });
    const { budget, amounts } = readOf(store);
    const file = readBudget(C.exportCertificationBc3(budget, amounts, list(store)[0]).bytes);
    assert.ok(file.ok);
    assert.equal(file.value.amounts.pem, closed.pem, step);
    assert.equal(file.value.budget.rates.vat, closed.rates.vat);
  }
});

await test('a new price costs what was typed, with indirect costs and whatever its breakdown adds up to', async () => {
  const part = (code, yield_, price) => ({ code, unit: 'u', summary: code, yield: yield_, price });
  const cases = [
    { price: 45, breakdown: [], costs: 45 },
    { price: 45, breakdown: [part('MO_X', 0.5, 30), part('MA_X', 1, 30)], costs: 45 },
    { price: 100, breakdown: [part('MO_X', 0.5, 30)], costs: 100 },
    { price: null, breakdown: [part('MO_X', 0.5, 30), part('MA_X', 1, 30)], costs: null }
  ];
  for (const indirect of [0, 6]) {
    for (const { price, breakdown, costs } of cases) {
      const store = await opened();
      if (indirect) store.edit({ do: 'general', rates: { indirect } });
      const made = prepareNewPriceClip({ code: 'PC01.01', unit: 'm2', summary: 'x', price, quantity: 2, certificationNumber: 1, breakdown });
      assert.ok('clip' in made);
      assert.equal(store.edit({ do: 'insert', parent: '04', at: 0, clip: made.clip, ...(price === null ? {} : { price }) }), null);
      const { budget, amounts } = readOf(store);
      assert.equal(amounts.items.get('04/PC01.01').price, costs ?? (amounts.basis.addIndirect ? roundTo(45 * (1 + indirect / 100), 2) : 45), JSON.stringify({ indirect, price, breakdown: breakdown.length }));
      const again = readBudget((await import('../src/domain/cost/bc3Write.ts')).writeBc3(budget, { charset: 'UTF-8' }).bytes);
      assert.equal(again.value.amounts.pem, amounts.pem);
    }
  }
  const twice = prepareNewPriceClip({ code: 'P', unit: 'u', summary: '', price: null, quantity: 1, certificationNumber: 1, breakdown: [part('A', 1, 2), part('A', 1, 3)] });
  assert.deepEqual(twice, { error: 'takenCode' }, 'the second price would be lost');
  assert.deepEqual(prepareNewPriceClip({ code: 'P', unit: 'u', summary: '', price: null, quantity: 1, certificationNumber: 1 }), { error: 'badNumber' });
});

await test('any changes at all: what was closed goes on adding up to the same', async () => {
  let seed = 7;
  const next = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const of = (all) => all[Math.floor(next() * all.length)];
  for (let round = 0; round < 40; round++) {
    const store = await opened();
    const leaves = leavesOf(readOf(store).budget.root);
    const some = (part) => Object.fromEntries(leaves.filter(() => next() < 0.6).map((l) => [l.id, roundTo(l.quantity * part, 2)]));
    store.putCertification({ number: 1, date: '2027-01-20', quantities: some(0.3) });
    store.putCertification({ number: 2, date: '2027-02-20', quantities: some(0.6) });
    close(store, 1);
    close(store, 2);
    const was = [summary(store, 1), summary(store, 2)];
    const same = (what) => {
      [1, 2].forEach((n, i) => {
        const now = summary(store, n);
        for (const key of ['cumulativePem', 'previousPem', 'periodPem', 'cumulativeTotal', 'periodTotal', 'budgetPem']) assert.equal(now[key], was[i][key], `${what} ${key}`);
        for (const key of ['cumulativeAmount', 'previousAmount', 'periodAmount', 'cumulativeQuantity']) assert.equal(roundTo(sum(now.rows, key), 1), roundTo(sum(was[i].rows, key), 1), `${what} ${key}`);
      });
    };
    for (let i = 0; i < 15; i++) {
      const { budget, amounts } = readOf(store);
      const all = [...amounts.items.keys()].filter((id) => id);
      const id = of(all);
      const change = of([
        { do: 'code', key: id.split("/").at(-1), code: `N${Math.floor(next() * 5)}` }, { do: 'delete', ids: [id] }, { do: 'price', id, price: roundTo(next() * 90, 2) },
        { do: 'quantity', id, quantity: roundTo(next() * 90, 2) }, { do: 'duplicate', ids: [id] },
        { do: 'move', ids: [id], parent: of(budget.root.children)?.id ?? '', at: 0 }, { do: 'general', rates: { vat: of([10, 21]) } }
      ]);
      if (next() < 0.2) store.undoEdit();
      else if (next() < 0.1) store.redoEdit();
      else store.edit(change);
      if (next() < 0.1) store.undoCertification();
      same(`round ${round} step ${i} ${JSON.stringify(change)}`);
      if (next() < 0.2) assert.deepEqual(C.cleanCertifications(structuredClone(list(store))), list(store));
    }
    while (store.getState().past.length > 0) store.undoEdit();
    same('undone');
    assert.ok(summary(store, 2).rows.every((r) => !r.gone));
  }
});

await test('with nothing else known the forecast is the budget, also when it writes more decimals than its header says', async () => {
  const file = '~V|x|FIEBDC-3/2020|t||ANSI|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0|~C|R##||Obra|0|~D|R##|C#\\1\\1\\|~C|C#||Cap|0|~D|C#|A\\1\\2.34567\\|~C|A|m2|Partida|1000|';
  const { budget, amounts } = readBudget(new TextEncoder().encode(file)).value;
  const [item] = leavesOf(budget.root);
  assert.notEqual(item.quantity, roundTo(item.quantity, budget.decimals.quantity));
  for (const quantities of [null, { [item.id]: item.quantity }]) {
    const certification = quantities && { number: 1, date: '2027-01-20', quantities };
    const forecast = computeFinalCostForecast(budget, amounts, { certification });
    assert.equal(forecast.forecastPem, amounts.pem);
    assert.equal(forecast.forecastTotal, amounts.total);
    assert.equal(forecast.overCertifiedCount, 0);
  }
});

console.log(`\n${passed} ok, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
