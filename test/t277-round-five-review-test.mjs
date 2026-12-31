// What the review of round 5 found: the assistant, the maintenance plan and the safety study.
// Run: node --experimental-strip-types test/t277-round-five-review-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { buildExternalPayload, parseExternalActionProposal, runLocalAssistant } = await import('../src/domain/cost/budgetAssistant.ts');
const M = await import('../src/domain/cost/maintenanceManual.ts');
const S = await import('../src/domain/cost/safetyHealth.ts');
const { defaultMaintenanceManualMeta } = await import('../src/domain/cost/maintenanceData.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
const failed = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed.push(name);
    console.log(`FAIL  ${name}\n      ${String(error.message).slice(0, 400)}`);
  }
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
/** Two chapters. `P` is in both, and `Q` only in the second. */
const FILE = '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|~C|R##||Obra||~D|R##|C1#\\1\\1\\C2#\\1\\1\\|~C|C1#||Uno||~C|C2#||Dos||~D|C1#|P\\1\\10\\|~D|C2#|P\\1\\5\\Q\\1\\2\\|~C|P|m2|p|100|~C|Q|m2|q|50|';
async function open() {
  const s = createBudgetStore(async (b, c) => readBudget(b, c));
  await s.open(new File([latin(FILE)], 'a.bc3'));
  return s;
}
const read = (s) => s.getState().read;
const ask = (s, text, locale = 'es-ES') => runLocalAssistant(text, read(s), locale);
const pem = (reply) => (reply.proposal?.preview.ok ? reply.proposal.preview.afterPem : null);
const s = await open();
assert.equal(read(s).amounts.pem, 1600);

await test('every word for lowering lowers', () => {
  for (const verb of ['baja', 'bajar', 'baixa', 'baixar', 'reduce', 'reducir', 'decrease', 'lower']) assert.equal(pem(ask(s, `${verb} precios 10%`)), 1440, verb);
  for (const verb of ['sube', 'subir', 'incrementa', 'aumenta', 'increase', 'raise']) assert.equal(pem(ask(s, `${verb} precios 10%`)), 1760, verb);
});

await test('an amount is read as people write it in each language', () => {
  const price = (text, locale) => ask(s, text, locale).proposal?.action.change.price;
  assert.equal(price('cambia precio Q a 1.250', 'es-ES'), 1250);
  assert.equal(price('cambia precio Q a 1.250,50', 'es-ES'), 1250.5);
  assert.equal(price('cambia precio Q a 12,5', 'es-ES'), 12.5);
  assert.equal(price('set price Q to 1,250', 'en-US'), 1250);
  assert.equal(price('cambia precio Q a 150.', 'es-ES'), 150);
});

await test('a chapter named in other words is that chapter, and what is not understood changes nothing', () => {
  for (const text of ['sube precios 10% en C2', 'sube precios 10% del capítulo C2', 'sube precios 10% en el capítulo C2', 'sube prezos 10% do capítulo C2', 'increase prices 10% in chapter C2']) {
    assert.deepEqual(ask(s, text).proposal?.action.change.prices, [['P', 110], ['Q', 55]], text);
  }
  assert.equal(ask(s, 'sube precios 10% solo a la madera').proposal, undefined);
  assert.equal(ask(s, 'sube precios 10% en C9').proposal, undefined);
});

await test('it says when the prices of a chapter are also in others', () => {
  assert.match(ask(s, 'sube precios 10% en C2').text, /otros capítulos/);
  assert.doesNotMatch(ask(s, 'sube precios 10%').text, /otros capítulos/);
});

await test('a code that is in several places is not changed in the first one without saying', () => {
  const reply = ask(s, 'cambia medicion P a 7');
  assert.equal(reply.proposal, undefined);
  assert.equal(reply.items.length, 2);
  assert.equal(ask(s, 'cambia medicion Q a 7').proposal?.preview.ok, true);
  // Its price is one, wherever it is.
  assert.equal(ask(s, 'cambia precio P a 7').proposal?.preview.ok, true);
  assert.equal(parseExternalActionProposal('```json\n{"action":"setQuantity","code":"P","quantity":7}\n```', read(s), 'es'), null);
});

await test('a model that names a chapter that is not there does not change the whole budget', () => {
  const from = (chapter) => parseExternalActionProposal('```json\n' + JSON.stringify({ action: 'scalePrices', percent: 10, chapter }) + '\n```', read(s), 'es');
  assert.equal(from('C9'), null);
  assert.equal(from('C1').preview.ok, true);
  assert.equal(from(undefined).action.change.prices.length, 2);
});

await test('nothing goes out under `localOnly`, and what goes out has no third parties or costs', async () => {
  const own = await open();
  own.edit({ do: 'extras', rows: [['costs', 'P', 77.77], ['suppliers', 's1', { name: 'SECRETO SL', taxId: 'B00000000', trades: [], contact: '', phone: '', email: '', notes: '' }]] });
  const config = { endpointUrl: 'https://x', model: '', includeInternalCosts: false, includeTechnicalModules: true };
  assert.equal(buildExternalPayload(read(own), { ...config, scope: 'localOnly' }).allowed, false);
  for (const scope of ['structureOnly', 'budgetNoThirdParty', 'selectedContext']) assert.doesNotMatch(buildExternalPayload(read(own), { ...config, scope }).payloadText, /SECRETO|77\.77/);
});

const task = (fields) => ({ code: 'M1', title: 'm', system: 'roof', frequencyMonths: 12, firstDueYear: 1, responsible: 'user', unitCost: 100, serviceLifeYears: null, itemIds: [], guids: [], instructions: '', standard: '', ...fields });
async function plan(fields, horizonYears = 10) {
  const own = await open();
  assert.equal(own.edit({ do: 'extras', rows: [['maintenance', 'mt1', task(fields)], ['maintenanceManual', 'meta', { ...defaultMaintenanceManualMeta(), horizonYears }]] }), null);
  return own;
}

await test('a task of every month is done twelve times in its first year too', async () => {
  const counts = async (fields) => M.evaluateMaintenancePlan(read(await plan(fields, 3))).byYear.map((y) => y.operationCount);
  assert.deepEqual(await counts({ frequencyMonths: 1 }), [12, 12, 12]);
  assert.deepEqual(await counts({ frequencyMonths: 6 }), [2, 2, 2]);
  assert.deepEqual(await counts({ frequencyMonths: 1, firstDueYear: 2 }), [0, 12, 12]);
  assert.deepEqual(await counts({ frequencyMonths: 12 }), [1, 1, 1]);
  assert.deepEqual(await counts({ frequencyMonths: 24, firstDueYear: 1 }), [1, 0, 1]);
  assert.deepEqual(await counts({ frequencyMonths: 60, firstDueYear: 3 }), [0, 0, 1]);
});

await test('the sheet works out the same as the screen', async () => {
  const { buildBudgetExcelSheets } = await import('../src/domain/cost/budgetExcel.ts');
  const own = await plan({ unitCost: 10.005 });
  own.edit({ do: 'extras', rows: [['safety', 'ss1', { code: 'S1', title: 's', category: 'ppe', unit: 'ud', quantity: 3, unitPrice: 10.005, risks: [], preventiveNotes: '', standard: '', itemIds: [] }]] });
  const { sheets } = buildBudgetExcelSheets(read(own).budget, read(own).amounts, { locale: 'es-ES' });
  const round = (value) => Math.round((value + 1e-9) * 100) / 100;
  for (const [column, row] of [[8, sheets.find((x) => x.rows[0]?.[0] === 'M1').rows[0]], [6, sheets.find((x) => x.rows[0]?.[0] === 'S1').rows[0]]]) {
    const n = (i) => (typeof row[i] === 'object' ? row[i].value : row[i]);
    assert.equal(round(n(column - 2) * n(column - 1)), row[column].value, String(row[0]));
  }
});

await test('the chapter of safety adds what its study says', async () => {
  const own = await open();
  own.edit({ do: 'extras', rows: [['safety', 'ss1', { code: 'S1', title: 's', category: 'ppe', unit: 'ud', quantity: 100, unitPrice: 1.005, risks: [], preventiveNotes: '', standard: '', itemIds: [] }], ['safety', 'ss2', { code: 'S2', title: 's', category: 'ppe', unit: 'ud', quantity: 7.123456, unitPrice: 1000, risks: [], preventiveNotes: '', standard: '', itemIds: [] }]] });
  assert.equal(S.previewSafetyChapterInsert(read(own), 'es').deltaPem, S.evaluateSafetyStudy(read(own)).safetyPem);
});

console.log(`${passed} passed, ${failed.length} failed`);
if (failed.length > 0) process.exit(1);
