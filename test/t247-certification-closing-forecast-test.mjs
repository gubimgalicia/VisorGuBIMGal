// G3: Certification closing, immutability across store/edits/tabs, new contradictory prices,
// materials on site (acopios), final cost forecast (over-100%, deductions, percentages, EV EAC),
// old session compatibility, and BC3 limitation warnings.
// Run: node --experimental-strip-types test/t247-certification-closing-forecast-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILDING_BC3 = readFileSync(path.join(REPO, 'test/fixtures/generated/building-5d.bc3'));

const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const {
  acopiosBalance,
  canReopenCertification,
  certifiedPem,
  cleanCertifications,
  closeCertification,
  evaluateCertification,
  exportCertificationBc3,
  reopenCertification
} = await import('../src/domain/cost/certification.ts');
const { changesBetween, withChanges } = await import('../src/domain/cost/certificationSync.ts');
const {
  computeFinalCostForecast,
  prepareNewPriceClip,
  splitApprovedAndNewPrices
} = await import('../src/domain/cost/costForecast.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}

const syncReader = async (bytes, charset) => readBudget(bytes, charset);

await test('closing a certification freezes amounts against later price edits, deletions, store edits, and undo; only last closed reopens', async () => {
  const store = createBudgetStore(syncReader);
  await store.open({ name: 'building-5d.bc3', arrayBuffer: async () => BUILDING_BC3.buffer.slice(BUILDING_BC3.byteOffset, BUILDING_BC3.byteOffset + BUILDING_BC3.byteLength) });
  const { budget, amounts } = store.getState().read;

  const c1Open = { number: 1, date: '2027-01-20', quantities: { '01/01.01': 4.32, '01/01.02': 270 } };
  store.putCertification(c1Open, null);
  const openPem1 = certifiedPem(budget, amounts, c1Open);
  assert.equal(openPem1, 739.82);

  // Close #1
  const c1Closed = closeCertification(budget, amounts, c1Open, '2027-01-21T10:00:00Z');
  assert.equal(store.putCertification(c1Closed, 1), true);
  assert.equal(c1Closed.closed.pem, 739.82);

  // Trying to edit quantities, date, or delete a closed certification MUST fail
  assert.equal(store.putCertification({ ...c1Closed, quantities: { '01/01.01': 1 } }, 1), false);
  assert.equal(store.putCertification({ ...c1Closed, date: '2027-01-25' }, 1), false);
  store.removeCertification(1);
  assert.equal(store.getState().certifications.length, 1, 'closed certification cannot be removed');

  // Undoing certification history MUST NOT unclose or alter closed #1
  store.undoCertification();
  assert.ok(store.getState().certifications[0].closed, 'undo must never unclose a closed certification');

  // Edit budget price of 01.01 from 86.88 to 500.00 AND delete 01.02: closed #1 keeps its frozen 739.82!
  assert.equal(store.edit({ do: 'price', id: '01/01.01', price: 500 }), null);
  assert.equal(store.edit({ do: 'delete', ids: ['01/01.02'] }), null);
  const afterEdit = store.getState().read;
  const evalFrozen = evaluateCertification(afterEdit.budget, afterEdit.amounts, store.getState().certifications[0]);
  assert.equal(evalFrozen.cumulativePem, 739.82, 'closed certification keeps exact frozen PEM after price edit & delete');
  assert.equal(certifiedPem(afterEdit.budget, afterEdit.amounts, store.getState().certifications[0]), 739.82);

  // Add and close #2: now #1 can NO LONGER be reopened, only #2!
  const c2Open = { number: 2, date: '2027-02-01', quantities: { '01/01.01': 4.32, '02/02.01': 3.024 } };
  store.putCertification(c2Open, null);
  const c2Closed = closeCertification(afterEdit.budget, afterEdit.amounts, c2Open);
  store.putCertification(c2Closed, 2);

  const list = store.getState().certifications;
  assert.equal(canReopenCertification(list, 1), false, 'earlier closed certification cannot be reopened');
  assert.equal(canReopenCertification(list, 2), true, 'last closed certification can be reopened');
  assert.equal(reopenCertification(list, 1), null);

  const reopened2 = reopenCertification(list, 2);
  assert.ok(reopened2 && !reopened2.closed);
  assert.equal(store.putCertification(reopened2, 2), true);
  assert.equal(canReopenCertification(store.getState().certifications, 1), true, 'after reopening #2, #1 becomes last closed');
});

await test('certificationSync protects closed certifications across tabs and old sessions clean cleanly', () => {
  // Old session format without `closed` or `materialsOnSite`
  const oldClean = cleanCertifications([{ number: 1, date: '2027-01-10', quantities: { '01/01.01': 2 } }]);
  assert.equal(oldClean.length, 1);
  assert.equal(oldClean[0].closed, undefined);
  assert.equal(oldClean[0].materialsOnSite, undefined);

  const { budget } = parseBc3(BUILDING_BC3);
  const amounts = budgetAmounts(budget);
  const c1 = { number: 1, date: '2027-01-20', quantities: { '01/01.01': 2 } };
  const c1Closed = closeCertification(budget, amounts, c1, '2027-01-21T00:00:00Z');

  // Tab A has closed #1; Tab B sends a later open edit AND a deletion -> BOTH MUST BE REJECTED!
  const clockA = new Map([[1, 100]]);
  const afterOpenOverwrite = withChanges(
    [c1Closed],
    [{ number: 1, value: { number: 1, date: '2027-01-20', quantities: { '01/01.01': 99 } }, at: 200 }],
    clockA
  );
  assert.ok(afterOpenOverwrite[0].closed, 'open edit from another tab cannot unclose/mutate closed cert');
  assert.equal(afterOpenOverwrite[0].quantities['01/01.01'], 2);

  const afterDelete = withChanges([c1Closed], [{ number: 1, value: null, at: 300 }], clockA);
  assert.equal(afterDelete.length, 1, 'deletion from another tab cannot delete closed cert');

  // Explicit reopen (matching quantities & date) from Tab B with later timestamp DOES apply!
  const afterReopen = withChanges(
    [c1Closed],
    [{ number: 1, value: { number: 1, date: '2027-01-20', quantities: { '01/01.01': 2 } }, at: 400 }],
    clockA
  );
  assert.equal(afterReopen[0].closed, undefined, 'explicit reopen of last closed cert syncs across tabs');

  // Closing wins over open certification on Tab B
  const clockB = new Map([[1, 50]]);
  const changesFromA = changesBetween([c1], [c1Closed], new Map([[1, 40]]), 60);
  const tabB = withChanges([c1], changesFromA, clockB);
  assert.ok(tabB[0].closed, 'closing propagates to other tabs');
});

await test('new contradictory prices insert via budgetStore.edit, split from approved totals, and warn on BC3 export', async () => {
  const store = createBudgetStore(syncReader);
  await store.open({ name: 'building-5d.bc3', arrayBuffer: async () => BUILDING_BC3.buffer.slice(BUILDING_BC3.byteOffset, BUILDING_BC3.byteOffset + BUILDING_BC3.byteLength) });
  const initialPem = store.getState().read.amounts.pem;

  const prep = prepareNewPriceClip({
    code: 'PC01.01',
    unit: 'm2',
    summary: 'Impermeabilización especial (contradictorio)',
    price: 45,
    quantity: 10,
    certificationNumber: 1,
    date: '2027-02-01',
    breakdown: [
      { code: 'MO_PC', unit: 'h', summary: 'Oficial', yield: 0.5, price: 30, type: '1' },
      { code: 'MAT_PC', unit: 'm2', summary: 'Lámina', yield: 1.0, price: 30, type: '3' }
    ]
  });
  assert.ok('clip' in prep);
  const refusal = store.edit({ do: 'insert', parent: '04', at: 2, clip: prep.clip, conflict: 'rename' });
  assert.equal(refusal, null);

  const now = store.getState().read;
  const split = splitApprovedAndNewPrices(now.budget, now.amounts);
  assert.equal(split.approvedPem, initialPem);
  assert.equal(split.newPricesPem, 450);
  assert.equal(split.totalPem, split.approvedPem + split.newPricesPem);
  assert.equal(split.newPriceItemIds.has('04/PC01.01'), true);
  assert.equal(now.budget.concepts['PC01.01'].contradictory.certificationNumber, 1);

  // Materials on site (acopios): deliver 100 u @ 10 € (= 1000 €), then use 40 u (= 600 €, period -400 €)
  const cert1 = closeCertification(now.budget, now.amounts, {
    number: 1,
    date: '2027-02-01',
    quantities: { '04/PC01.01': 10 },
    materialsOnSite: [{ id: 'a1', code: 'AC01', description: 'Acero acopiado', unit: 'kg', deliveredQty: 100, usedQty: 0, unitPrice: 10 }]
  });
  const cert2 = {
    number: 2,
    date: '2027-03-01',
    quantities: { '04/PC01.01': 10 },
    materialsOnSite: [{ id: 'a1', code: 'AC01', description: 'Acero acopiado', unit: 'kg', deliveredQty: 100, usedQty: 40, unitPrice: 10 }]
  };
  assert.equal(acopiosBalance(cert1.materialsOnSite), 1000);
  const ev2 = evaluateCertification(now.budget, now.amounts, cert2, cert1);
  assert.equal(ev2.acopiosPrevious, 1000);
  assert.equal(ev2.acopiosCumulative, 600);
  assert.equal(ev2.acopiosPeriod, -400);

  // Export BC3 includes PC01.01 and warns about closed status, materials on site, and contradictory marker!
  const exp = exportCertificationBc3(now.budget, now.amounts, cert1);
  assert.ok(exp.bc3Budget.concepts['PC01.01'], 'new price exported in BC3');
  assert.deepEqual(exp.bc3Limitations.sort(), ['closedStatus', 'contradictoryTag', 'materialsOnSite']);

  // Single undo step removes the new price cleanly
  store.undoEdit();
  assert.equal(store.getState().read.amounts.pem, initialPem);
});

await test('final cost forecast handles over-100% certified items, deductions, percentage items, and EV EAC (never inventing missing data)', () => {
  const bc3 = [
    '~V|Test|FIEBDC-3/2020|Test||UTF-8|',
    '~K|\\2\\2\\3\\2\\2\\2\\2\\2\\2\\3\\2\\2\\EUR\\|0\\13\\6\\0\\21\\|',
    '~C|R##||Obra Previsión|0|',
    '~D|R##|C1#\\1\\1\\|',
    '~C|C1#||Capítulo 1|0|',
    '~D|C1#|P1\\1\\10\\P2\\1\\-4\\%CC\\1\\0.05\\|',
    '~C|P1|m3|Hormigón|100|',
    '~C|P2|m2|Deducción huecos|50|',
    '~C|%CC|%|Control calidad 5%|0|'
  ].join('');
  const { budget } = parseBc3(new TextEncoder().encode(bc3), 'UTF-8');
  const amounts = budgetAmounts(budget);
  // Budget: P1 = 1000, P2 = -200, %CC = 5% of 800 = 40 => PEM = 840

  // Certify P1 above 100% (12 m³ -> 1200 €) and deduction P2 above 100% (-5 m² -> -250 €)
  // Forecast base = 1200 - 250 = 950; %CC 5% = 47.50 => Forecast PEM = 997.50!
  const cert = { number: 1, date: '2027-02-01', quantities: { 'C1/P1': 12, 'C1/P2': -5, 'C1/%25CC': 0.05 } };

  // Without earnedValue actual costs -> evEac MUST be null (never invented!)
  const fNoEv = computeFinalCostForecast(budget, amounts, { certification: cert, earnedValue: null });
  assert.equal(fNoEv.evEac, null);
  assert.equal(fNoEv.overCertifiedCount, 3, 'P1, P2 deduction, and %CC all exceeded 100%');
  assert.equal(fNoEv.forecastPem, 997.5);
  assert.equal(fNoEv.deviationVsApproved, 157.5);
  assert.ok(fNoEv.sources.includes('budget') && fNoEv.sources.includes('certification'));
  assert.ok(!fNoEv.sources.includes('earnedValue'));

  // With earnedValue that HAS typed actual costs -> evEac = BAC / CPI
  const fWithEv = computeFinalCostForecast(budget, amounts, {
    certification: cert,
    earnedValue: {
      budget: 840,
      earned: 420,
      actual: { cost: 525, earned: 420, cpi: 0.8, tasks: 1, of: 2 },
      outside: 0
    }
  });
  assert.ok(fWithEv.evEac !== null);
  assert.equal(fWithEv.evEac.eac, 1050, '840 / 0.8 = 1050');
  assert.ok(fWithEv.sources.includes('earnedValue'));

  // With earnedValue that has NO actual costs -> evEac MUST still be null
  const fNoActual = computeFinalCostForecast(budget, amounts, {
    certification: cert,
    earnedValue: { budget: 840, earned: 420, outside: 0 }
  });
  assert.equal(fNoActual.evEac, null);
});

console.log(`\nt247-certification-closing-forecast-test: ${passed} passed`);
