// What the third round of the bug hunt found in the tools.
// Run: node --experimental-strip-types test/t283-hunt-round-three-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const load = (name) => import(`../src/domain/cost/${name}.ts`);
const { readBudget } = await load('readBudget');
const { budgetAmounts } = await load('amounts');
const { editBudget } = await load('editBudget');
const safety = await load('safetyHealth');
const waste = await load('wasteManagement');
const quality = await load('qualityControl');
const maintenance = await load('maintenanceManual');

let passed = 0;
const failed = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed.push(name);
    console.log(`  FAIL  ${name}\n${err.message}`);
  }
}
const found = readBudget(new TextEncoder().encode(
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|2\\2\\2\\3\\2\\2\\2\\2\\EUR\\|3\\13\\6\\0\\21|~C|R##||Obra||~D|R##|C1#\\1\\1\\|~C|C1#||Uno||~D|C1#|E1\\1\\120.5\\H1\\1\\33.33\\L1\\1\\250\\|' +
  '~C|E1|m3|excavacion de zanjas|12.35|~C|H1|m3|hormigon en zapatas|110.27|~C|L1|m2|ladrillo ceramico en fachada|45.5|'
));
assert.ok(found.ok);
const after = (read, change) => {
  const { budget } = editBudget(read, change);
  return { budget, amounts: budgetAmounts(budget, read.amounts.basis) };
};
const proposed = (read) => {
  let next = read;
  for (const { rows } of [waste.suggestWasteRules(read), quality.suggestQualityPlan(read, 'es'), safety.suggestSafetyStudy(read, 'es'), maintenance.suggestMaintenancePlan(read, 'es')]) next = after(next, { do: 'extras', rows });
  return next;
};
const study = proposed(found.value);
const inserted = after(study, {
  do: 'insert', parent: study.budget.root.id, at: 1, conflict: 'rename', clip: safety.buildSafetyChapterClip(study.budget, study.amounts.basis, 'es').clip
});

test('R3-A01 the study says that waste is sorted below the thresholds too', () => {
  const summary = waste.computeWasteSummary(study);
  const config = waste.wasteStudyOf(study.budget);
  for (const locale of ['es', 'gl', 'en']) {
    for (const text of [waste.wasteStudyToHtml(study, summary, config, locale), waste.wasteStudyToMarkdown(study, summary, config, locale)]) assert.ok(text.includes('7/2022'), locale);
  }
});

test('R3-A03 the chapter of safety is not part of the work that it is compared with', () => {
  const [before, now] = [study, inserted].map((read) => safety.evaluateSafetyStudy(read));
  assert.ok(before.shareOfPemPct > 0);
  assert.deepEqual([now.workPem, now.shareOfPemPct], [before.workPem, before.shareOfPemPct]);
  assert.equal(now.existingChapter.pem, now.safetyPem);
});

test('R3-A03 nor are its items something to sort, test or maintain', () => {
  for (const { rows } of [waste.suggestWasteRules(inserted), quality.suggestQualityPlan(inserted, 'es'), safety.suggestSafetyStudy(inserted, 'es'), maintenance.suggestMaintenancePlan(inserted, 'es')]) assert.deepEqual(rows, []);
});

const { runLocalAssistant } = await load('budgetAssistant');
const ask = (locale, text) => runLocalAssistant(text, found.value, locale);

test('R3-A04 an order that is not understood is not answered with something else', () => {
  for (const [locale, text] of [['es', 'baja los precios un 150%'], ['es', 'sube los precios de Fontanería un 5%'], ['es', 'borra la partida H1'], ['es', 'cambia gastos generales a 200'], ['es', 'añade un capítulo Urbanización'], ['gl', 'elimina a partida H1'], ['en', 'delete item H1']]) {
    const reply = ask(locale, text);
    assert.equal(reply.proposal, undefined, text);
    assert.match(reply.text, /No se entiende|Non se entende|not understood/, text);
  }
  for (const [locale, text] of [['es', 'buscar hormigon'], ['es', 'las 3 partidas más caras'], ['es', '¿Cuánto cuesta la obra?'], ['gl', 'canto custa a obra'], ['en', 'how much is the total']]) assert.doesNotMatch(ask(locale, text).text, /No se entiende|Non se entende|not understood/, text);
});

test('R3-A04 the usual ways of saying it in each language are understood', () => {
  const change = (locale, text) => ask(locale, text).proposal?.action.change;
  assert.deepEqual(change('gl', 'pon o IVE ao 10%'), { do: 'general', rates: { vat: 10 } });
  assert.deepEqual(change('es', 'pon la baja al 7%'), { do: 'general', rates: { discount: 7 } });
  assert.deepEqual(change('en', 'set the VAT to 10%'), { do: 'general', rates: { vat: 10 } });
  assert.equal(change('en', 'set the price of H1 to 160.50')?.price, 160.5);
  assert.equal(change('en', 'set the quantity of H1 to 12')?.quantity, 12);
  assert.ok(change('en', 'increase the prices by 5%'));
  assert.match(ask('en', 'items without price').text, /audit/);
});

test('R3-A05 a proposal is written in the language of whoever reads it', () => {
  const says = (locale, text) => ask(locale, text).proposal.action.summary;
  assert.equal(says('es', 'pon el IVA al 10,5 %'), 'Cambiar IVA al 10,5 %');
  assert.equal(says('gl', 'pon o IVE ao 10,5 %'), 'Cambiar IVE ao 10,5 %');
  assert.equal(says('en', 'set VAT to 10.5%'), 'Change VAT to 10.5%');
  assert.equal(says('es', 'cambia la medición de H1 a 120,5'), 'Cambiar medición de H1 a 120,5');
});

console.log(`\nt283: ${passed} passed, ${failed.length} failed`);
if (failed.length > 0) process.exit(1);
