// Compare two budgets (A1): pure domain comparison function (reused by A2 and B1),
// added/removed/changed items, measurement/price/amount diffs, chapters & subchapters,
// repeated codes, moved items, aliases, percent items, deductions, rates/currency/decimals,
// prototype-safe codes, 20,000-item performance, and Excel export round-trip.
// Run: node --experimental-strip-types test/t300-compare-budgets-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { compareBudgets, budgetComparisonToXlsx } = await import('../src/domain/cost/compareBudgets.ts');
const { listWorkbookSheets, readXlsxTable } = await import('../src/domain/spreadsheet/xlsxReader.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const utf8 = (text) => new TextEncoder().encode(text);
const parse = (text) => {
  const res = readBudget(utf8(text));
  assert.ok(res.ok, 'expected valid BC3');
  return res.value;
};

const HEAD_DEFAULT = '~V|x|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';

const BASE_BC3 =
  `${HEAD_DEFAULT}` +
  '~C|OBRA##||Proyecto base|0|' +
  '~C|C01#||Cimentación|0|' +
  '~C|C02#||Estructura|0|' +
  '~C|P01|m3|Hormigón de limpieza|100|' +
  '~C|P02|m2|Encofrado losa|25|' +
  '~C|P03|kg|Acero corrugado|2|' +
  '~C|M01|kg|Acero B500S|1.50|3|' +
  '~C|MO1|h|Oficial ferralla|25|1|' +
  '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|' +
  '~D|C01#|P01\\1\\10\\P02\\1\\20\\|' +
  '~D|C02#|P03\\1\\1000\\|' +
  '~D|P03|M01\\1\\1\\MO1\\1\\0.02\\|' +
  '~T|P01|Hormigón HM-20/P/20/I.|';

const MODIFIED_BC3 =
  `${HEAD_DEFAULT}` +
  '~C|OBRA##||Proyecto modificado|0|' +
  '~C|C01#||Cimentación|0|' +
  '~C|C02#||Estructura|0|' +
  '~C|C03#||Albañilería|0|' +
  '~C|P01|m3|Hormigón de limpieza|110|' + // qty 10->12, price 100->110: 1000 -> 1320 (+320)
  // P02 removed (-500)
  '~C|P03|kg|Acero corrugado|2|' + // unchanged (2000)
  '~C|M01|kg|Acero B500S|1.50|3|' +
  '~C|MO1|h|Oficial ferralla|25|1|' +
  '~C|P04|m2|Fábrica de ladrillo|40|' + // added in C03: 15 * 40 = 600
  '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\C03#\\1\\1\\|' +
  '~D|C01#|P01\\1\\12\\|' +
  '~D|C02#|P03\\1\\1000\\|' +
  '~D|C03#|P04\\1\\15\\|' +
  '~D|P03|M01\\1\\1\\MO1\\1\\0.02\\|' +
  '~T|P01|Hormigón HM-20/P/20/I.|';

await test('identical budgets produce zero differences and no -0', () => {
  const a = parse(BASE_BC3);
  const b = parse(BASE_BC3);
  const cmp = compareBudgets(a, b);
  assert.equal(cmp.counts.added, 0);
  assert.equal(cmp.counts.removed, 0);
  assert.equal(cmp.counts.changed, 0);
  assert.equal(cmp.counts.unchanged, 3);
  assert.equal(cmp.totals.pem.delta, 0);
  assert.equal(Object.is(cmp.totals.pem.delta, -0), false);
  assert.equal(cmp.totals.total.delta, 0);
  assert.ok(cmp.chapters.every((c) => c.status === 'unchanged' && c.deltaAmount === 0));
  assert.ok(cmp.items.every((i) => i.status === 'unchanged' && i.deltaAmount === 0));
  assert.equal(cmp.currencyMismatch, null);
  assert.equal(cmp.ratesDiffer.length, 0);
  assert.equal(cmp.decimalsDiffer, false);
});

await test('added, removed, and changed items with exact chapter and total reconciliation', () => {
  const a = parse(BASE_BC3);
  const b = parse(MODIFIED_BC3);
  const cmp = compareBudgets(a, b);

  // Base PEM: P01(1000) + P02(500) + P03(2000) = 3500
  // Other PEM: P01(1320) + P03(2000) + P04(600) = 3920 -> delta = +420
  assert.equal(cmp.totals.pem.base, 3500);
  assert.equal(cmp.totals.pem.other, 3920);
  assert.equal(cmp.totals.pem.delta, 420);
  assert.ok(Math.abs(cmp.totals.pem.deltaPct - 420 / 3500) < 1e-9);

  // Added (+600) + Removed (-500) + Changed (+320) = +420
  assert.equal(cmp.totals.addedAmount, 600);
  assert.equal(cmp.totals.removedAmount, -500);
  assert.equal(cmp.totals.changedAmount, 320);
  assert.equal(cmp.totals.addedAmount + cmp.totals.removedAmount + cmp.totals.changedAmount, cmp.totals.pem.delta);

  // Overhead (13%), Profit (6%), PEC, VAT (21%), Total
  assert.equal(cmp.totals.overhead.delta, Number((b.amounts.overhead - a.amounts.overhead).toFixed(2)));
  assert.equal(cmp.totals.profit.delta, Number((b.amounts.profit - a.amounts.profit).toFixed(2)));
  assert.equal(cmp.totals.pec.delta, Number((b.amounts.pec - a.amounts.pec).toFixed(2)));
  assert.equal(cmp.totals.vat.delta, Number((b.amounts.vat - a.amounts.vat).toFixed(2)));
  assert.equal(cmp.totals.total.delta, Number((b.amounts.total - a.amounts.total).toFixed(2)));

  // Item P01: qty 10->12 (+2), price 100->110 (+10), amount 1000->1320 (+320)
  // quantityEffect = (12 - 10) * 100 = 200; priceEffect = 12 * (110 - 100) = 120; 200 + 120 = 320
  const p01 = cmp.items.find((i) => i.code === 'P01');
  assert.ok(p01);
  assert.equal(p01.status, 'changed');
  assert.equal(p01.deltaQuantity, 2);
  assert.equal(p01.deltaPrice, 10);
  assert.equal(p01.deltaAmount, 320);
  assert.equal(p01.quantityEffect, 200);
  assert.equal(p01.priceEffect, 120);
  assert.equal(p01.changes.quantity, true);
  assert.equal(p01.changes.price, true);
  assert.equal(p01.changes.money, true);

  const p02 = cmp.items.find((i) => i.code === 'P02');
  assert.equal(p02?.status, 'removed');
  assert.equal(p02?.deltaAmount, -500);

  const p04 = cmp.items.find((i) => i.code === 'P04');
  assert.equal(p04?.status, 'added');
  assert.equal(p04?.deltaAmount, 600);
  assert.equal(p04?.deltaAmountPct, null);

  // Chapters: C01 (1500 -> 1320, -180), C02 (2000 -> 2000, 0), C03 (0 -> 600, +600)
  assert.equal(cmp.chapters.length, 3);
  const c01 = cmp.chapters.find((c) => c.code === 'C01');
  const c02 = cmp.chapters.find((c) => c.code === 'C02');
  const c03 = cmp.chapters.find((c) => c.code === 'C03');
  assert.equal(c01?.deltaAmount, -180);
  assert.equal(c01?.status, 'changed');
  assert.equal(c02?.deltaAmount, 0);
  assert.equal(c02?.status, 'unchanged');
  assert.equal(c03?.deltaAmount, 600);
  assert.equal(c03?.status, 'added');
  const sumChapters = cmp.chapters.reduce((s, c) => s + c.deltaAmount, 0);
  assert.equal(sumChapters, cmp.totals.pem.delta);
});

await test('repeated item codes across chapters match exact id first without false pairing', () => {
  const a = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|C1#||Cap 1|0|~C|C2#||Cap 2|0|~C|P1|u|Común|50|' +
      '~D|R##|C1#\\1\\1\\C2#\\1\\1\\|~D|C1#|P1\\1\\4\\|~D|C2#|P1\\1\\6\\|'
  );
  const b = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|C1#||Cap 1|0|~C|C2#||Cap 2|0|~C|P1|u|Común|50|' +
      '~D|R##|C1#\\1\\1\\C2#\\1\\1\\|~D|C1#||~D|C2#|P1\\1\\6\\|'
  );
  const cmp = compareBudgets(a, b);
  assert.equal(cmp.counts.removed, 1);
  assert.equal(cmp.counts.unchanged, 1);
  assert.equal(cmp.counts.changed, 0);
  const removed = cmp.items.find((i) => i.status === 'removed');
  assert.equal(removed?.baseId, 'C1/P1');
  assert.equal(cmp.totals.pem.delta, -200);
});

await test('moved item across chapters is paired by code when matchMovedByCode is true, and split when false', () => {
  const a = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|C1#||Cap 1|0|~C|C2#||Cap 2|0|~C|P1|m2|Solado|30|' +
      '~D|R##|C1#\\1\\1\\C2#\\1\\1\\|~D|C1#|P1\\1\\10\\|~D|C2#||'
  );
  const b = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|C1#||Cap 1|0|~C|C2#||Cap 2|0|~C|P1|m2|Solado|30|' +
      '~D|R##|C1#\\1\\1\\C2#\\1\\1\\|~D|C1#||~D|C2#|P1\\1\\10\\|'
  );
  const cmpMoved = compareBudgets(a, b);
  assert.equal(cmpMoved.counts.changed, 1);
  assert.equal(cmpMoved.counts.moved, 1);
  assert.equal(cmpMoved.counts.added, 0);
  assert.equal(cmpMoved.counts.removed, 0);
  assert.equal(cmpMoved.totals.pem.delta, 0);
  const c1 = cmpMoved.chapters.find((c) => c.code === 'C1');
  const c2 = cmpMoved.chapters.find((c) => c.code === 'C2');
  assert.equal(c1?.deltaAmount, -300);
  assert.equal(c1?.movedOut, 1);
  assert.equal(c2?.deltaAmount, 300);
  assert.equal(c2?.movedIn, 1);

  const cmpStrict = compareBudgets(a, b, { matchMovedByCode: false });
  assert.equal(cmpStrict.counts.removed, 1);
  assert.equal(cmpStrict.counts.added, 1);
  assert.equal(cmpStrict.counts.moved, 0);
});

await test('non-monetary changes (unit, summary, text, breakdown) and aliases are detected', () => {
  const a = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|C1#||Cap 1|0|~C|P1\\ALT1|m2|Pintura plástica|10|' +
      '~C|M1|l|Pintura|5|3|~C|MO1|h|Pintor|20|1|' +
      '~D|R##|C1#\\1\\1\\|~D|C1#|P1\\1\\5\\|~D|P1|M1\\1\\1\\MO1\\1\\0.25\\|~T|P1|Dos manos.|'
  );
  const b = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|C1#||Cap 1|0|~C|ALT1|m3|Pintura acrílica|10|' +
      '~C|M1|l|Pintura|5|3|~C|MO1|h|Pintor|20|1|' +
      '~D|R##|C1#\\1\\1\\|~D|C1#|ALT1\\1\\5\\|~D|ALT1|M1\\1\\1.2\\MO1\\1\\0.2\\|~T|ALT1|Tres manos.|'
  );
  const cmp = compareBudgets(a, b);
  assert.equal(cmp.counts.changed, 1);
  assert.equal(cmp.counts.unitChanged, 1);
  const item = cmp.items[0];
  assert.equal(item.code, 'P1');
  assert.equal(item.otherCode, 'ALT1');
  assert.equal(item.changes.money, false);
  assert.equal(item.changes.metadata, true);
  assert.equal(item.changes.unit, true);
  assert.equal(item.changes.summary, true);
  assert.equal(item.changes.text, true);
  assert.equal(item.changes.breakdown, true);
  assert.equal(item.deltaAmount, 0);
});

await test('percent items, deductions, nested subchapters, and direct root items reconcile cleanly', () => {
  const a = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|C1#||Cap 1|0|~C|S1#||Subcap 1|0|' +
      '~C|P1|m2|Base|100|~C|DED|u|Descuento|-50|~C|%MED||Medios auxiliares|0|~C|ROOTP|u|Directa|20|' +
      '~D|R##|C1#\\1\\1\\ROOTP\\1\\2\\|~D|C1#|S1#\\1\\1\\|~D|S1#|P1\\1\\10\\DED\\1\\1\\%MED\\1\\0.02\\|'
  );
  const b = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|C1#||Cap 1|0|~C|S1#||Subcap 1|0|' +
      '~C|P1|m2|Base|100|~C|DED|u|Descuento|-80|~C|%MED||Medios auxiliares|0|~C|ROOTP|u|Directa|35|' +
      '~D|R##|C1#\\1\\1\\ROOTP\\1\\2\\|~D|C1#|S1#\\1\\1\\|~D|S1#|P1\\1\\15\\DED\\1\\1\\%MED\\1\\0.02\\|'
  );
  const cmp = compareBudgets(a, b);
  const pctItem = cmp.items.find((i) => i.code === '%MED');
  assert.ok(pctItem?.isPercent);
  // Base of %MED: a = 1000 - 50 = 950 (2% = 19); b = 1500 - 80 = 1420 (2% = 28.40); delta = +9.40
  assert.equal(pctItem.baseAmount, 19);
  assert.equal(pctItem.otherAmount, 28.4);
  assert.equal(pctItem.deltaAmount, 9.4);

  // Deduction: -50 -> -80 => delta = -30, deltaPct = -30 / |-50| = -0.6 (negative sign matches delta)
  const ded = cmp.items.find((i) => i.code === 'DED');
  assert.equal(ded?.deltaAmount, -30);
  assert.ok(ded && ded.deltaAmountPct < 0);

  // Subchapter counts populated
  const c1 = cmp.chapters.find((c) => c.code === 'C1');
  assert.equal(c1?.subchapters.length, 1);
  assert.equal(c1?.subchapters[0].counts.changed, 3);

  // Direct root bucket exists and chapters sum to PEM
  const rootBucket = cmp.chapters.find((c) => c.isRootDirect);
  assert.ok(rootBucket);
  assert.equal(rootBucket.deltaAmount, 30);
  const sumChapters = Number(cmp.chapters.reduce((s, c) => s + c.deltaAmount, 0).toFixed(2));
  assert.equal(sumChapters, cmp.totals.pem.delta);
});

await test('currency mismatch, rates differences, decimals mismatch, price bank, and empty budget warnings', () => {
  const eur = parse(
    '~V|x|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|' +
      '~C|R##||Obra|0|~C|C1#||Cap|0|~C|P1|u|Uno|10|~D|R##|C1#\\1\\1\\|~D|C1#|P1\\1\\1\\|'
  );
  const usdBank = parse(
    '~V|x|FIEBDC-3/2020|b||UTF-8||0|~K||6\\10\\6\\5\\10|3\\3\\\\3\\3\\\\3\\2\\2\\2\\2\\3\\2\\2\\USD\\|' +
      '~C|R##||Banco|0|~C|C1#||Cap|0|~C|P1|u|Uno|10|~D|R##|C1#\\1\\1\\|~D|C1#|P1\\1\\1\\|'
  );
  const cmp = compareBudgets(eur, usdBank);
  assert.deepEqual(cmp.currencyMismatch, { base: 'EUR', other: 'USD' });
  assert.equal(cmp.decimalsDiffer, true);
  assert.deepEqual(cmp.priceBankWarning, { base: false, other: true });
  const rateFields = cmp.ratesDiffer.map((r) => r.field).sort();
  assert.deepEqual(rateFields, ['discount', 'indirect', 'overhead', 'vat']);

  // Empty budget vs non-empty
  const empty = parse(`${HEAD_DEFAULT}~C|R##||Vacío|0|`);
  const cmpEmpty = compareBudgets(empty, eur);
  assert.equal(cmpEmpty.counts.added, 1);
  assert.equal(cmpEmpty.totals.pem.base, 0);
  assert.equal(cmpEmpty.totals.pem.other, 10);
  assert.equal(cmpEmpty.totals.pem.deltaPct, null);
});

await test('prototype-polluting codes do not crash', () => {
  const a = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|constructor#||Cap|0|~C|toString|u|Partida|12|~D|R##|constructor#\\1\\1\\|~D|constructor#|toString\\1\\2\\|'
  );
  const b = parse(
    `${HEAD_DEFAULT}` +
      '~C|R##||Obra|0|~C|constructor#||Cap|0|~C|toString|u|Partida|15|~D|R##|constructor#\\1\\1\\|~D|constructor#|toString\\1\\2\\|'
  );
  const cmp = compareBudgets(a, b);
  assert.equal(cmp.totals.pem.delta, 6);
  assert.equal(cmp.items[0].code, 'toString');
});

await test('20,000-item budget comparison completes quickly', () => {
  const makeLarge = (bumpEvery) => {
    const concepts = { R: { code: 'R', unit: '', summary: 'Large', prices: [0], chapter: true, breakdown: [] } };
    const chapters = [];
    for (let c = 0; c < 40; c++) {
      const chCode = `C${String(c).padStart(2, '0')}`;
      concepts[chCode] = { code: chCode, unit: '', summary: `Cap ${c}`, prices: [0], chapter: true, breakdown: [] };
      const children = [];
      for (let i = 0; i < 500; i++) {
        const code = `P${c}_${i}`;
        const price = bumpEvery && i % bumpEvery === 0 ? 11 : 10;
        concepts[code] = { code, unit: 'u', summary: `Partida ${code}`, prices: [price], breakdown: [] };
        children.push({ id: `${chCode}/${code}`, concept: code, code, chapter: false, children: [], quantity: 2, lines: [] });
      }
      chapters.push({ id: chCode, concept: chCode, code: chCode, chapter: true, children, quantity: 1, lines: [] });
    }
    const budget = {
      kind: 'budget',
      header: { owner: '', version: 'FIEBDC-3/2020', date: '', program: '', title: 'Large', priceLabels: [], comment: '', baseUrl: '' },
      currency: 'EUR',
      root: { id: '', concept: 'R', code: 'R', chapter: true, children: chapters, quantity: 1, lines: [] },
      concepts,
      rates: { indirect: 0, overhead: 13, profit: 6, discount: 0, vat: 21 },
      decimals: { chapterYield: 3, amount: 2, factor: 3, yield: 3, itemPrice: 2, breakdownAmount: 2, simplePrice: 2, units: 2, dimensions: 2, quantity: 2, lineQuantity: 2, auxiliaryPrice: 2 },
      bimFiles: [],
      rawRecords: []
    };
    return { budget, amounts: budgetAmounts(budget) };
  };
  const a = makeLarge(0);
  const b = makeLarge(10);
  const t0 = performance.now();
  const cmp = compareBudgets(a, b);
  const elapsed = performance.now() - t0;
  assert.equal(cmp.counts.total, 20000);
  assert.equal(cmp.counts.changed, 2000);
  assert.equal(cmp.totals.pem.delta, 4000);
  assert.ok(elapsed < 1000, `expected <1000ms for 20k items, got ${elapsed.toFixed(1)}ms`);
});

await test('Excel export produces valid two-sheet workbook with chapters, totals, and items', async () => {
  const a = parse(BASE_BC3);
  const b = parse(MODIFIED_BC3);
  const cmp = compareBudgets(a, b);
  const bytes = await budgetComparisonToXlsx(
    cmp,
    {
      sheetChapters: 'Capítulos',
      sheetItems: 'Partidas',
      baseLabel: 'Base',
      otherLabel: 'Modificado',
      colCode: 'Código',
      colChapter: 'Capítulo',
      colUnit: 'Ud.',
      colItem: 'Partida',
      colStatus: 'Estado',
      colBaseQty: 'Med. A',
      colOtherQty: 'Med. B',
      colDeltaQty: 'Δ Med.',
      colBasePrice: 'Precio A',
      colOtherPrice: 'Precio B',
      colDeltaPrice: 'Δ Precio',
      colBaseAmount: 'Importe A',
      colOtherAmount: 'Importe B',
      colDeltaAmount: 'Δ Importe',
      colDeltaPct: 'Δ %',
      colAdded: 'Nuevas',
      colRemoved: 'Quitadas',
      colChanged: 'Cambiadas',
      rootDirectTitle: 'Sin capítulo',
      rowPem: 'PEM',
      rowOverhead: 'GG',
      rowProfit: 'BI',
      rowPec: 'PEC',
      rowDiscount: 'Baja',
      rowVat: 'IVA',
      rowTotal: 'Total',
      statusLabels: { added: 'Nueva', removed: 'Quitada', changed: 'Cambiada', unchanged: 'Igual' }
    },
    'EUR'
  );
  const meta = await listWorkbookSheets(bytes);
  assert.deepEqual(meta.sheetNames, ['Capítulos', 'Partidas']);
  const chSheet = await readXlsxTable(bytes, { sheetName: 'Capítulos' });
  const pemRow = chSheet.rows.find((r) => r['Capítulo'] === 'PEM');
  assert.ok(pemRow);
  assert.equal(Number(pemRow['Importe A (Base)']), 3500);
  assert.equal(Number(pemRow['Importe B (Modificado)']), 3920);
  assert.equal(Number(pemRow['Δ Importe']), 420);
  const itSheet = await readXlsxTable(bytes, { sheetName: 'Partidas' });
  assert.equal(itSheet.rows.length, 4); // P01, P02, P03, P04
});

console.log(`PASS t300-compare-budgets (${passed} tests)`);
