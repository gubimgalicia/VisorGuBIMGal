// Unit tests for A2: multi-contractor offer comparison, change warnings, homogeneous base-qty PEM,
// Budget.extras.offers persistence (.datos5d, undo/redo), applying winning prices (sale & cost A3),
// and Excel export. Run: node --experimental-strip-types test/t303-contractor-offers-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { budgetMargins } = await import('../src/domain/cost/itemCosts.ts');
const { listWorkbookSheets, readXlsxRowsByColumnLetters } = await import('../src/domain/spreadsheet/xlsxReader.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const O = await import('../src/domain/cost/contractorOffers.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const enc = (text) => new TextEncoder().encode(text);
const HEAD_EUR = '~V|VisorGuBIMGal Test|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const HEAD_USD = '~V|VisorGuBIMGal Test|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\USD\\|';
const HEAD_RATES = '~V|VisorGuBIMGal Test|FIEBDC-3/2020|p||UTF-8||2|~K||0\\15\\8\\5\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';

const BASE_BC3 = enc(
  `${HEAD_EUR}` +
    '~C|OBRA##||Proyecto Base A2|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|100|~C|P02|m2|Encofrado|25|~C|P03|kg|Acero|2|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|~D|C02#|P03\\1\\1000\\|'
);
// Base PEM = 10*100 + 20*25 + 1000*2 = 1000 + 500 + 2000 = 3500

// Offer A: clean bid (same quantities, units, rates), 10% cheaper across the board -> PEM = 3150
const OFFER_A_BC3 = enc(
  `${HEAD_EUR}` +
    '~C|OBRA##||Proyecto Base A2|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|90|~C|P02|m2|Encofrado|22.5|~C|P03|kg|Acero|1.8|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|~D|C02#|P03\\1\\1000\\|'
);

// Offer B: sneaky bid — lowers P01 quantity from 10 to 5, omits P02, changes P03 unit to t, adds P04, changes rates!
// Offered PEM = 5*120 + 1000*1.7 + 1*100 = 600 + 1700 + 100 = 2400 (looks cheapest, but homogeneous PEM = 10*120 + 1000*1.7 = 2900 with 500 omitted!)
const OFFER_B_BC3 = enc(
  `${HEAD_RATES}` +
    '~C|OBRA##||Proyecto Base A2|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|120|~C|P03|t|Acero|1.7|~C|P04|ud|Partida extra|100|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\5\\|~D|C02#|P03\\1\\1000\\P04\\1\\1\\|'
);

// Offer C: puts P02 at price 0, otherwise higher prices -> PEM = 10*110 + 20*0 + 1000*2.1 = 3200
const OFFER_C_BC3 = enc(
  `${HEAD_EUR}` +
    '~C|OBRA##||Proyecto Base A2|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|110|~C|P02|m2|Encofrado|0|~C|P03|kg|Acero|2.1|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|~D|C02#|P03\\1\\1000\\|'
);

// Offer D: wrong currency (USD)
const OFFER_USD_BC3 = enc(
  `${HEAD_USD}` +
    '~C|OBRA##||Proyecto Base A2|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|50|~C|P02|m2|Encofrado|10|~C|P03|kg|Acero|1|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|~D|C02#|P03\\1\\1000\\|'
);

const read = (bytes) => {
  const res = readBudget(bytes);
  assert.equal(res.ok, true);
  return res.value;
};

const makeLoaded = (id, name, bytes, extra = {}) => ({
  id,
  offer: { name, fileName: `${id}.bc3`, date: '2026-12-31', bc3: new Blob([bytes]), ...extra },
  read: read(bytes)
});

await test('compares multiple offers, ranks comparable bids, excludes foreign currency, and computes homogeneous PEM', () => {
  const base = read(BASE_BC3);
  const comp = O.compareOffers(base, [
    makeLoaded('a', 'Constructora A', OFFER_A_BC3),
    makeLoaded('b', 'Constructora B', OFFER_B_BC3),
    makeLoaded('c', 'Constructora C', OFFER_C_BC3),
    makeLoaded('usd', 'Foreign Bid', OFFER_USD_BC3)
  ]);

  assert.equal(comp.basePem, 3500);
  assert.equal(comp.offers.length, 4);

  const [a, b, c, usd] = comp.offers;
  // Offer A: clean, zero warnings, PEM 3150 (-10%)
  assert.equal(a.pem.other, 3150);
  assert.equal(a.pem.delta, -350);
  assert.equal(a.homogeneousPem, 3150);
  assert.equal(a.omittedBasePem, 0);
  assert.equal(a.warnings.length, 0);
  assert.equal(a.rankByPem, 1); // 3150, and prices every item. B (2400) and C (3200) leave one without a price

  // Offer B: sneaky bid — warnings for qtyChanged, removedItems, addedItems, unitChanged, ratesChanged
  assert.equal(b.pem.other, 2400);
  assert.equal(b.homogeneousPem, 2900); // 10*120 + 1000*1.7
  assert.equal(b.matchedBasePem, 3000); // P01(1000) + P03(2000)
  assert.equal(b.omittedBasePem, 500); // P02 omitted!
  const bKinds = new Set(b.warnings.map((w) => w.kind));
  assert.ok(bKinds.has('removedItems'));
  assert.ok(bKinds.has('addedItems'));
  assert.ok(bKinds.has('quantityChanged'));
  assert.ok(bKinds.has('unitChanged'));
  assert.ok(bKinds.has('ratesChanged'));
  assert.equal(b.rankByPem, 2);

  // Offer C: zeroPricedItems warning on P02
  assert.equal(c.pem.other, 3200);
  assert.ok(c.warnings.some((w) => w.kind === 'zeroPricedItems' && w.count === 1));
  assert.equal(c.rankByPem, 3);

  // Offer USD: currencyMismatch, NOT comparable, null rank, never wins minPrice
  assert.equal(usd.comparable, false);
  assert.equal(usd.rankByPem, null);
  assert.equal(usd.rankByTotal, null);
  assert.ok(usd.warnings.some((w) => w.kind === 'currencyMismatch'));

  // Item matrix: 3 base items + 1 contractor-added item (P04) = 4 rows
  assert.equal(comp.items.length, 4);
  const p01 = comp.items.find((it) => it.code === 'P01');
  assert.deepEqual(p01.minPriceOfferIds, ['a']); // 90 < 110 < 120 (USD excluded!)
  assert.deepEqual(p01.maxPriceOfferIds, ['b']); // 120
  assert.equal(p01.cells.b.flags.quantity, true);
  assert.equal(p01.cells.b.hasAlert, true);

  // P03: B changed unit to 't', so B is excluded from comparable minPrice on P03!
  const p03 = comp.items.find((it) => it.code === 'P03');
  assert.deepEqual(p03.minPriceOfferIds, ['a']); // A=1.8 vs C=2.1 (B excluded for unit mismatch, USD for currency)
  assert.equal(p03.cells.b.flags.unit, true);

  const p04 = comp.items.find((it) => it.code === 'P04');
  assert.equal(p04.addedByContractor, true);
  assert.equal(p04.cells.b.status, 'added');
  assert.equal(p04.cells.a.status, 'absent');
});

await test('handles ranking ties correctly', () => {
  const base = read(BASE_BC3);
  const comp = O.compareOffers(base, [
    makeLoaded('a1', 'Tie 1', OFFER_A_BC3),
    makeLoaded('a2', 'Tie 2', OFFER_A_BC3),
    makeLoaded('c', 'Higher', OFFER_C_BC3)
  ]);
  assert.equal(comp.offers[0].rankByPem, 1);
  assert.equal(comp.offers[1].rankByPem, 1);
  assert.equal(comp.offers[2].rankByPem, 3);
});

await test('stores offers in Budget.extras with undo/redo, exclusive selection, and .datos5d round-trip', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([BASE_BC3], 'base.bc3'));

  const offerA = { name: 'Constructora A', fileName: 'a.bc3', date: '2026-12-31', bc3: new Blob([OFFER_A_BC3]) };
  const offerB = { name: 'Constructora B', fileName: 'b.bc3', date: '2026-12-31', notes: 'Plazo 6 meses', bc3: new Blob([OFFER_B_BC3]) };

  const addedA = O.addOfferRows(store.getState().read.budget, offerA);
  assert.equal(store.edit({ do: 'extras', rows: addedA.rows }), null);
  const addedB = O.addOfferRows(store.getState().read.budget, offerB);
  assert.equal(store.edit({ do: 'extras', rows: addedB.rows }), null);

  assert.equal(O.offersOf(store.getState().read.budget).length, 2);
  // Adding offers must NOT mark the BC3 itself unsaved, only dataSaved
  assert.equal(store.getState().revision, store.getState().saved);
  assert.notEqual(store.getState().revision, store.getState().dataSaved);

  // Exclusive selection
  store.edit({ do: 'extras', rows: O.selectOfferRows(store.getState().read.budget, addedA.id) });
  assert.equal(store.getState().read.budget.extras.offers[addedA.id].selected, true);
  store.edit({ do: 'extras', rows: O.selectOfferRows(store.getState().read.budget, addedB.id) });
  assert.equal(store.getState().read.budget.extras.offers[addedA.id].selected, undefined);
  assert.equal(store.getState().read.budget.extras.offers[addedB.id].selected, true);

  // Rename & update notes
  store.edit({
    do: 'extras',
    rows: O.updateOfferRows(store.getState().read.budget, addedB.id, { name: 'Constructora B Renombrada', notes: 'Válida 30 días' })
  });
  assert.equal(store.getState().read.budget.extras.offers[addedB.id].name, 'Constructora B Renombrada');
  assert.equal(store.getState().read.budget.extras.offers[addedB.id].notes, 'Válida 30 días');

  // Round-trip through .datos5d ZIP
  const zipBytes = await writeExtras(store.getState().read.budget);
  const restored = await readExtras(zipBytes);
  assert.equal('refused' in restored, false);
  assert.equal(restored.unread, 0);
  const restoredB = restored.extras.offers[addedB.id];
  assert.equal(restoredB.name, 'Constructora B Renombrada');
  assert.equal(restoredB.selected, true);
  assert.deepEqual(new Uint8Array(await restoredB.bc3.arrayBuffer()), OFFER_B_BC3);

  // Remove and undo
  store.edit({ do: 'extras', rows: O.removeOfferRows(addedA.id) });
  assert.equal(O.offersOf(store.getState().read.budget).length, 1);
  store.undoEdit();
  assert.equal(O.offersOf(store.getState().read.budget).length, 2);

  // Malformed offer row rejected cleanly
  assert.equal(store.edit({ do: 'extras', rows: [['offers', 'bad', { name: '', fileName: 'x', date: '', bc3: 'not-a-blob' }]] }), 'badNumber');
});

await test('planApplyOffer applies winning prices as sale prices or A3 cost prices with safety guards', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([BASE_BC3], 'base.bc3'));

  // Foreign currency refused
  assert.deepEqual(O.planApplyOffer(store.getState().read, makeLoaded('usd', 'USD', OFFER_USD_BC3), 'sale'), {
    refused: 'currencyMismatch'
  });

  // Sneaky Offer B: skips P02 (unmatched/omitted) and P03 (unit changed m3/kg -> t!), applies only P01 (120)
  const planB = O.planApplyOffer(store.getState().read, makeLoaded('b', 'B', OFFER_B_BC3), 'sale');
  assert.equal('refused' in planB, false);
  assert.equal(planB.changedCount, 1);
  assert.equal(planB.unmatchedCount, 1);
  assert.equal(planB.unitMismatchSkipped, 1);
  assert.equal(planB.beforePem, 3500);
  assert.equal(planB.afterPem, 3700); // P01: 10*120 + P02: 500 + P03: 2000 = 3700

  // Offer C: skips zero price on P02 unless includeZero: true
  const planCDefault = O.planApplyOffer(store.getState().read, makeLoaded('c', 'C', OFFER_C_BC3), 'sale');
  assert.equal(planCDefault.zeroSkipped, 1);
  assert.equal(planCDefault.changedCount, 2);
  const planCWithZero = O.planApplyOffer(store.getState().read, makeLoaded('c', 'C', OFFER_C_BC3), 'sale', { includeZero: true });
  assert.equal(planCWithZero.zeroSkipped, 0);
  assert.equal(planCWithZero.changedCount, 3);
  assert.equal(planCWithZero.afterPem, 3200);

  // Apply clean Offer A as A3 cost prices -> sale PEM stays 3500, A3 margins show cost 3150, margin 350!
  const planCost = O.planApplyOffer(store.getState().read, makeLoaded('a', 'A', OFFER_A_BC3), 'cost');
  assert.equal('refused' in planCost, false);
  assert.equal(planCost.changedCount, 3);
  assert.equal(store.edit(planCost.change), null);
  assert.equal(store.getState().read.amounts.pem, 3500);
  const margins = budgetMargins(store.getState().read);
  assert.equal(margins.items.get('').cost, 3150);
  assert.equal(margins.items.get('').sale, 3500);
  assert.equal(margins.missing.length, 0);

  // Apply clean Offer A as sale prices -> PEM becomes 3150, undoable in 1 step!
  const planSale = O.planApplyOffer(store.getState().read, makeLoaded('a', 'A', OFFER_A_BC3), 'sale');
  assert.equal(planSale.afterPem, 3150);
  assert.equal(store.edit(planSale.change), null);
  assert.equal(store.getState().read.amounts.pem, 3150);
  store.undoEdit();
  assert.equal(store.getState().read.amounts.pem, 3500);
});

await test('exports offer comparison matrix to valid 3-sheet .xlsx workbook', async () => {
  const base = read(BASE_BC3);
  const comp = O.compareOffers(base, [
    makeLoaded('a', 'Constructora A', OFFER_A_BC3, { selected: true }),
    makeLoaded('b', 'Constructora B', OFFER_B_BC3)
  ]);
  const bytes = await O.offerComparisonToXlsx(
    comp,
    {
      sheetSummary: 'Capítulos y totales',
      sheetItems: 'Comparativo partidas',
      sheetWarnings: 'Avisos',
      colCode: 'Código',
      colChapter: 'Capítulo',
      colUnit: 'Ud',
      colItem: 'Partida',
      colBaseQty: 'Med. base',
      colBasePrice: 'Precio base',
      colBaseAmount: 'Importe base',
      colOfferPrice: (n) => `${n} (P)`,
      colOfferAmount: (n) => `${n} (Imp)`,
      colOfferDelta: (n) => `${n} (Dif)`,
      colOfferDeltaPct: (n) => `${n} (%)`,
      colContractor: 'Contratista',
      colSeverity: 'Nivel',
      colWarning: 'Aviso',
      colAlerts: 'Avisos',
      rowPem: 'PEM',
      rowPec: 'PEC',
      rowTotal: 'Total',
      rowHomogeneousPem: 'PEM med. base',
      rowMatchedBasePem: 'PEM base de lo ofertado',
      rowSelected: 'Elegida',
      yes: 'Sí',
      no: 'No',
      rootDirectTitle: 'Sin capítulo',
      severityDanger: 'Crítico',
      severityWarn: 'Aviso',
      warningText: (w) => w.kind
    },
    'EUR'
  );
  const meta = await listWorkbookSheets(bytes);
  assert.deepEqual(meta.sheetNames, ['Capítulos y totales', 'Comparativo partidas', 'Avisos']);
  // The difference that a row shows is with the figures that it has beside it, or above it.
  const totals = (await readXlsxRowsByColumnLetters(bytes, { sheetName: 'Capítulos y totales' })).rows;
  const [matched, same] = ['PEM base de lo ofertado', 'PEM med. base'].map((name) => totals.find((r) => r.cells.B === name).cells);
  for (const [value, delta] of [['D', 'E'], ['G', 'H']]) assert.equal(Number(same[value]) - Number(matched[value]), Number(same[delta]));
  assert.equal(same.C ?? '', '');
  const itemSheet = await readXlsxRowsByColumnLetters(bytes, { sheetName: 'Comparativo partidas' });
  // Sheet 2 has header + 4 items (3 base + 1 added)
  assert.equal(itemSheet.rows.length, 5);
  const warnSheet = await readXlsxRowsByColumnLetters(bytes, { sheetName: 'Avisos' });
  // Sheet 3 has header + warnings of B (A has 0 warnings)
  assert.ok(warnSheet.rows.length >= 6);
});

await test('handles large budget (5,000 items x 3 offers) swiftly', () => {
  const mkLarge = (mult) => {
    const concepts = ['~C|OBRA##||Grande|0|~C|C01#||Cap 1|0|'];
    const rels = [];
    for (let i = 1; i <= 5000; i++) {
      const code = `P${String(i).padStart(5, '0')}`;
      concepts.push(`~C|${code}|m2|Partida ${i}|${(10 * mult).toFixed(2)}|`);
      rels.push(`${code}\\1\\2\\`);
    }
    return enc(`${HEAD_EUR}${concepts.join('')}~D|OBRA##|C01#\\1\\1\\|~D|C01#|${rels.join('')}|`);
  };
  const base = read(mkLarge(1));
  const o1 = makeLoaded('o1', 'O1', mkLarge(0.95));
  const o2 = makeLoaded('o2', 'O2', mkLarge(0.9));
  const o3 = makeLoaded('o3', 'O3', mkLarge(1.05));
  const t0 = Date.now();
  const comp = O.compareOffers(base, [o1, o2, o3]);
  const ms = Date.now() - t0;
  assert.equal(comp.items.length, 5000);
  assert.equal(comp.offers[1].rankByPem, 1);
  assert.ok(ms < 5000, `Expected < 5000ms, got ${ms}ms`);
});

console.log(`t303: ${passed} passed`);
