// Unit tests of what the review of round 4 (docs/24) put right: waste and environmental records as the format writes them,
// estimates that do not take the place of what a file says, and figures that come back from a field as they were.
// Run: node --experimental-strip-types test/t275-round-four-review-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { parseBc3Environmental, wasteIndicatorsForConcept, carbonIndicatorsForConcept, normalizeLerCode } = await import('../src/domain/cost/bc3Environmental.ts');
const { computeWasteSummary, suggestWasteRules } = await import('../src/domain/cost/wasteManagement.ts');
const { computeCarbonSummary, suggestReferenceCarbonFactors, importEnvironmentalCatalog, serializeEnvironmentalCatalogJson } = await import('../src/domain/cost/carbonFootprint.ts');
const { evaluateQualityPlan, qualityPlanToMarkdown } = await import('../src/domain/cost/qualityControl.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { formatEditable, parseAmount } = await import('../src/ui/components/cost/costFormat.ts');
const { exportBudgetExcel } = await import('../src/domain/cost/budgetExcel.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { listWorkbookSheets, readXlsxRowsByColumnLetters } = await import('../src/domain/spreadsheet/xlsxReader.ts');
const { gl } = await import('../src/shared/i18n/index.ts');
const { setLocale } = await import('../src/ui/i18n/index.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const bc3 = (...records) => new TextEncoder().encode(['~V|x|FIEBDC-3/2020|t||UTF-8||2|', '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|', '~C|O##||Obra|0|', '~D|O##|C1#\\1\\1\\|', '~C|C1#||Capítulo|0|', ...records].join('\r\n'));
const read = (...records) => {
  const result = readBudget(bc3(...records), 'UTF-8');
  assert.ok(result.ok);
  return result.value;
};
const open = async (...records) => {
  const store = createBudgetStore(async (bytes, charset) => readBudget(bytes, charset));
  await store.open(new File([bc3(...records)], 'obra.bc3'));
  return store;
};
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

/** The example of the format, with quantities in ~D for its two materials. */
const EXAMPLE = [
  '~D|C1#|Padre\\1\\10\\|', '~C|Padre|m2|Pared|50|', '~D|Padre|Hijo3\\1\\2\\Hijo4\\1\\0.5\\|', '~C|Hijo3|u|Ladrillo|1||3|', '~C|Hijo4|m3|Mortero|1||3|',
  '~C|Hijo1|u|Demolición 1|0||4|', '~C|Hijo2|u|Demolición 2|0||4|', '~C|Hijo5|u|Embalaje 1|0||4|', '~C|Hijo6|u|Embalaje 2|0||4|',
  '~R | Padre | 1 \\ Hijo1 \\ r \\ 3 \\ \\ | 1 \\ Hijo2 \\ r \\ 1.5 \\ \\ | 0 \\ Hijo3 \\ rp \\ 1.3 \\ \\ | 0 \\ Hijo4 \\ rp \\ 1.5 \\ \\ | 3 \\ Hijo5 \\ r \\ 7 \\ \\ | 3 \\ Hijo6 \\ r \\ 8.2 \\ \\ | |',
  '~X | Hijo1 | ler \\ 010407 \\ m \\ 7 \\ v \\ 20 \\ |', '~X | Hijo2 | ler \\ 010502 \\ m \\ 8 \\ v \\ 21 \\ |', '~X | Hijo3 | ler \\ 010301 \\ m \\ 9 \\ v \\ 22 \\ |',
  '~X | Hijo4 | ler \\ 010702 \\ m \\ 10 \\ v \\ 23 \\ |', '~X | Hijo5 | ler \\ 010801 \\ m \\ 11 \\ v \\ 24 \\ |', '~X | Hijo6 | ler \\ 010903 \\ m \\ 12 \\ v \\ 25 \\ |'
];

await test('the example of the format: what is demolished, lost and thrown away, by ~R and ~X', () => {
  const { budget, warnings } = read(...EXAMPLE);
  assert.equal(warnings.some((w) => w.kind === 'unusedRecords'), false);
  const waste = Object.fromEntries(wasteIndicatorsForConcept(budget, 'Padre').map((w) => [w.ler, w]));
  const want = { '01 04 07': [3 * 7, 3 * 20], '01 05 02': [1.5 * 8, 1.5 * 21], '01 03 01': [2 * 1.3 * 9, 2 * 1.3 * 22], '01 07 02': [0.5 * 1.5 * 10, 0.5 * 1.5 * 23], '01 08 01': [7 * 11, 7 * 24], '01 09 03': [8.2 * 12, 8.2 * 25] };
  assert.deepEqual(Object.keys(waste).sort(), Object.keys(want).sort());
  for (const [ler, [kg, m3]] of Object.entries(want)) {
    assert.equal(waste[ler].unit, 'kg');
    near(waste[ler].ratioPerUnit, kg);
    near(kg / 1000 / waste[ler].density, m3);
  }
  assert.deepEqual(wasteIndicatorsForConcept(budget, 'Hijo3'), [], 'a material is no waste');
});

await test('a wall of a real bank: the class says the LER, and the packaging is of the material', () => {
  const { budget } = read(
    '~D|C1#|P6143\\1\\100\\|', '~C|P6143|m2|Tabique|20|', '~D|P6143|B0F13\\1.02\\31.86\\|', '~C|B0F13|u|Ladrillo|0.2||3|',
    '~C|ZZ18975#||170102 (ladrillos)|||5|', '~C|ZZ19003#||150103 (envases de madera)|||5|', '~C|ZF48|u|palet madera|0||4|',
    '~R|P6143|0\\B0F13\\rp\\0.01960784\\\\||', '~R|B0F13|3\\ZF48\\r\\0.00038\\\\||',
    '~X|B0F13|m\\1.9\\v\\0.00138\\ler\\ZZ18975\\ce\\4.7292\\GWP-total\\0.42835|', '~X|ZF48|m\\27\\v\\0.144\\ler\\ZZ19003\\|'
  );
  const waste = Object.fromEntries(wasteIndicatorsForConcept(budget, 'P6143').map((w) => [w.ler, w.ratioPerUnit]));
  near(waste['17 01 02'], 1.02 * 31.86 * 0.01960784 * 1.9);
  near(waste['15 01 03'], 1.02 * 31.86 * 0.00038 * 27);
  const carbon = carbonIndicatorsForConcept(budget, 'B0F13');
  assert.deepEqual([carbon.gwpKgCo2e, carbon.energyMj], [0.42835, 4.7292]);
});

await test('a real file: the LER codes of its ~X are read, and nothing is made up of them', () => {
  const file = new URL('./models/bc3/brises.bc3', import.meta.url);
  if (!existsSync(file)) return console.log('      (no real files here)');
  const result = readBudget(new Uint8Array(readFileSync(file)));
  assert.ok(result.ok);
  const { lerByConcept, definitions } = parseBc3Environmental(result.value.budget.rawRecords);
  assert.equal(lerByConcept.get('re170201'), '17 02 01');
  assert.deepEqual([...definitions.values()].map((d) => [d.code, d.unit]), [['ce', 'MJ'], ['m', 'kg'], ['v', 'm3'], ['ler', ''], ['eCO2', 'kg']]);
  assert.equal(computeWasteSummary(result.value).totals.weightT, 0);
  const back = readBudget(writeBc3(result.value.budget, { charset: 'UTF-8' }).bytes, 'UTF-8');
  assert.ok(back.ok && parseBc3Environmental(back.value.budget.rawRecords).lerByConcept.size === lerByConcept.size);
});

await test('a cycle and a component that is not there leave no waste and no endless loop', () => {
  const { budget } = read('~D|C1#|A\\1\\1\\|', '~C|A|u|a|1|', '~D|A|B\\1\\1\\|', '~C|B|u|b|1|', '~D|B|A\\1\\1\\|', '~R|A|3\\NO\\r\\2\\\\|3\\E\\r\\x\\\\||', '~X|E|ler\\150101\\m\\1\\|');
  assert.deepEqual(wasteIndicatorsForConcept(budget, 'A'), []);
});

await test('hazardous waste is so without its mark', () => {
  assert.deepEqual(['170605', '17 06 05*', '17 05 04', 'RCD_170903'].map(normalizeLerCode), ['17 06 05*', '17 06 05*', '17 05 04', '17 09 03*']);
  const sum = computeWasteSummary(read('~D|C1#|P\\1\\10\\|', '~C|P|m2|Placas|1|', '~X|P|RCD_170605\\5\\|'));
  assert.deepEqual([sum.byLer[0].hazardous, sum.totals.hazardousT], [true, 0.05]);
});

await test('the CO2 is the total, whatever comes after it, and energy alone is no footprint', () => {
  const co2 = (...values) => carbonIndicatorsForConcept(read('~D|C1#|P\\1\\10\\|', '~C|P|m2|x|1|', `~X|P|${values.join('\\')}\\|`).budget, 'P');
  assert.equal(co2('GWP-total', 100, 'GWP-fossil', 120, 'GWP-biogenic', -20).gwpKgCo2e, 100);
  assert.equal(co2('eCO2', 0.41, 'ce', 5.4).gwpKgCo2e, 0.41);
  assert.equal(co2('GWP-total', 1, 'PERT', 3, 'PENRT', 4).energyMj, 7);
  assert.equal(computeCarbonSummary(read('~D|C1#|P\\1\\10\\|', '~C|P|m2|x|1|', '~X|P|ce\\5.4\\|')).totals.coveredItems, 0);
});

const WALLS = ['~D|C1#|P1\\1\\10\\P2\\1\\10\\|', '~C|P1|m2|Muro A|10|', '~D|P1|H\\1\\0.5\\|', '~C|P2|m2|Muro B de ladrillo|10|', '~D|P2|H\\1\\0.5\\|', '~C|H|m3|Hormigón|5|'];

await test('averages: the same material counts the same in every item, and asking twice changes nothing', async () => {
  const store = await open(...WALLS);
  const now = () => store.getState().read;
  const { rows } = suggestReferenceCarbonFactors(now());
  assert.deepEqual(rows.map(([, key]) => key), ['H']);
  store.edit({ do: 'extras', rows });
  const [a, b] = computeCarbonSummary(now()).items;
  assert.ok(a.gwpKgCo2e > 0 && a.gwpKgCo2e === b.gwpKgCo2e);
  assert.deepEqual(suggestReferenceCarbonFactors(now()).rows, []);
});

await test('neither averages nor estimates take the place of what the file or a bank says', () => {
  const own = read(...WALLS, '~X|H|GWP-total\\100\\|');
  assert.deepEqual(suggestReferenceCarbonFactors(own).rows, []);
  const bank = [{ name: 'banco', budget: own.budget }];
  assert.deepEqual(suggestReferenceCarbonFactors(read(...WALLS), { banks: bank }).rows, []);
  const demolition = ['~D|C1#|D\\1\\10\\|', '~C|D|m3|Demolición de hormigón|5|', '~C|E|u|Escombro|0||4|'];
  assert.equal(suggestWasteRules(read(...demolition)).rows.length, 1);
  assert.deepEqual(suggestWasteRules(read(...demolition, '~R|D|1\\E\\r\\1\\\\||', '~X|E|ler\\170101\\m\\900\\v\\0.6\\|')).rows, []);
});

await test('an average goes on being one after it is saved to a file and read again', async () => {
  const store = await open(...WALLS);
  store.edit({ do: 'extras', rows: suggestReferenceCarbonFactors(store.getState().read).rows });
  const { budget } = store.getState().read;
  const { rows } = importEnvironmentalCatalog(budget, serializeEnvironmentalCatalogJson(budget));
  store.edit({ do: 'extras', rows });
  assert.equal(computeCarbonSummary(store.getState().read).totals.hasIndicativeReference, true);
});

await test('the same waste taken to two places is two lines, and the lines of the whole work are of no chapter', async () => {
  const store = await open(...WALLS);
  const rule = (id, treatment) => ({ id, ler: '17 01 01', category: 'stony', hazardous: false, unit: 't', ratioPerUnit: 1, density: 1.4, treatment, unitCost: 10, costUnit: 't' });
  const line = { id: 'm1', ler: '15 01 01', name: '', category: 'packaging', hazardous: false, volumeM3: 4, weightT: 1, density: 0.25, treatment: 'recycling', unitCost: 1, costUnit: 't' };
  store.edit({ do: 'extras', rows: [['waste', 'P1', [rule('a', 'recycling'), rule('b', 'landfill')]], ['wasteStudy', 'study', { workType: 'newBuild', areaM2: 0, containerM3: 5, preventionNotes: '', separationNotes: '', destinationNotes: '', extraLines: [line] }]] });
  const all = computeWasteSummary(store.getState().read);
  assert.deepEqual(all.byLer.map((r) => [r.ler, r.treatment, r.weightT]).sort(), [['15 01 01', 'recycling', 1], ['17 01 01', 'landfill', 10], ['17 01 01', 'recycling', 10]]);
  assert.equal(computeWasteSummary(store.getState().read, { chapterIds: [store.getState().read.budget.root.children[0].id] }).totals.weightT, 20);
});

await test('a figure comes back from its field as it was, in the three languages', () => {
  for (const locale of ['es', 'gl', 'en']) {
    setLocale(locale);
    for (const value of [1.234, 3.125, 0.012, 1550, 12345.678, 0, 295, 0.0055]) assert.equal(parseAmount(formatEditable(value), locale), value, `${locale} ${value}`);
  }
  setLocale('es');
});

await test('a bar in a name does not break the table of the quality plan', async () => {
  const store = await open(...WALLS);
  store.edit({ do: 'extras', rows: [['quality', 'qc1', { code: 'E1', title: 'Rotura | 28 días', category: 'material', itemId: null, itemCode: '', itemSummary: '', standard: '', frequency: '', lotSize: null, plannedCount: 1, unitCost: 0, guids: [], results: [], notes: '' }]] });
  const now = store.getState().read;
  assert.ok(qualityPlanToMarkdown(now, evaluateQualityPlan(now), 'es').includes('Rotura \\| 28 días'));
});

await test('the reports of purchases say how each paper is in their own language, and no code of ours', async () => {
  const store = await open(...WALLS);
  const line = { id: 'l1', kind: 'work', ref: 'C1/P1', code: 'P1', unit: 'm2', summary: 'Muro A', quantity: 1, price: 10 };
  const paper = { date: '2026-05-10', supplier: 's1', vat: 21, retention: 0, note: '', lines: [line] };
  store.edit({ do: 'extras', rows: [
    ['suppliers', 's1', { name: 'Uno', taxId: 'B1', trade: '', contact: '', email: '', phone: '', note: '' }],
    ['contracts', 'c1', { ...paper, kind: 'contract', number: 'C-1', title: 'Muros', status: 'signed', days: 30, start: '', end: '' }],
    ['invoices', 'i1', { ...paper, kind: 'received', number: 'F-1', due: '', contract: null, deliveries: [], customer: '', taxId: '', certification: null, status: 'approved', paid: '', stated: null }]
  ] });
  const { budget, amounts } = store.getState().read;
  for (const [locale, signed, approved] of [['es', 'Firmado', 'Aprobada'], ['gl', gl.cost.contracts.status.signed, gl.cost.invoices.status.approved]]) {
    const text = (kind) => JSON.stringify(budgetReportToSvgPages(budget, amounts, { kind, paper: 'A4', orientation: 'portrait', locale }).pages);
    assert.ok(text('purchases').includes(signed) && text('invoices').includes(approved));
    assert.ok(!/approved|signed|\(B\d/.test(text('purchases') + text('invoices')));
    const book = await exportBudgetExcel(budget, amounts, { locale, includePurchases: true });
    const { sheetNames } = await listWorkbookSheets(book);
    const cells = JSON.stringify(await Promise.all(sheetNames.map((sheetName) => readXlsxRowsByColumnLetters(book, { sheetName }))));
    assert.ok(cells.includes(signed) && cells.includes(approved) && !cells.includes('"approved"'));
  }
});

await test('twenty thousand items with waste are counted in less than two seconds', () => {
  const n = 20000;
  const items = Array.from({ length: n }, (_, i) => `I${i}`);
  const { budget, amounts } = read(`~D|C1#|${items.map((c) => `${c}\\1\\1\\`).join('')}|`, ...items.flatMap((c) => [`~C|${c}|m2|x|1|`, `~D|${c}|B\\1\\2\\|`]), '~C|B|u|b|1|', '~C|E|u|e|0||4|', '~R|B|3\\E\\r\\1\\\\||', '~X|E|ler\\150101\\m\\1\\v\\0.01\\|');
  const start = performance.now();
  const sum = computeWasteSummary({ budget, amounts });
  const took = performance.now() - start;
  near(sum.totals.weightT, 40);
  assert.ok(took < 2000, `${Math.round(took)} ms`);
});

console.log(`t275-round-four-review-test: ${passed} pass`);
