import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const {
  defaultParametricSelection,
  evaluateParametric,
  isBc3ParametricRecord,
  isParametricConcept,
  parametricConceptsOf,
  parametricOf,
  prepareParametricInsert
} = await import('../src/domain/cost/parametricPrices.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');

const encoder = new TextEncoder();
const toBytes = (text) => encoder.encode(text);
const mustRead = (text) => {
  const r = readBudget(typeof text === 'string' ? toBytes(text) : text);
  assert.equal(r.ok, true);
  return r.value;
};

const PARAM_BANK_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|synth||UTF-8||1|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\3\\3\\3\\2\\EUR\\|',
  '~C|PBANK##||Banco Paramétrico A9|0|',
  '~D|PBANK##|E04#\\1\\1\\|',
  '~C|E04#||Estructuras de hormigón|0|',
  '~D|E04#|E04H$\\1\\1\\E04M$\\1\\1\\|',
  '~C|E04H$|m2|Muro de hormigón armado paramétrico|0|',
  '~C|E04M$|m2|Tabique con rango de altura|0|',
  '~C|MO01|h|Oficial 1ª ferralla/encofrador|25.00||1|',
  '~C|MT_HA25|m3|Hormigón HA-25/B/20/IIa|82.00||3|',
  '~C|MT_HA30|m3|Hormigón HA-30/B/20/IIIa|96.00||3|',
  '~C|MT_ACERO|kg|Acero corrugado B500S|1.45||3|',
  '~C|MT_ENCOF|m2|Encofrado metálico reutilizable|12.50||2|',
  [
    '~P|E04H$|',
    '\\COMENTARIO\\El visto lleva encofrado\\',
    '\\Espesor del muro \\ 20 cm \\ 25 cm \\ 30 cm \\',
    '\\ Tipo de hormigón \\ HA-25 \\ HA-30 \\',
    '\\Acabado\\Normal\\Visto\\',
    '#Medidas en metros',
    '%S(3)= 0.20, 0.25,',
    '       0.30',
    '%G=18*(%A=a)+24*(%A=b)+30*(%A=c)   # kg/m2',
    '$H(2)="normal","visto"',
    '$E="No se admite hormigón "+$B+" visto en "+$A',
    '%E=(%A=a) & (%B=b) & (%C=c)',
    '$E="No hay visto de esos"',
    '%E=(%A=a) & %B=b & %C=b',
    'MO01 : 0.8+%S(%A)*2',
    'MT_HA25: %S(%A)*1.05*(%B=a)',
    'MT_HA30: %S(%A)*1.05*(%B=b)',
    'MT_ACERO:%G',
    'MT_ENCOF: 1.00 : 2*(%C=b)',
    '%: 2',
    '\\RESUMEN\\Muro de hormigón armado $B de $A de espesor, acabado $H(%C)\\',
    '\\T\\Ejecución de muro $B de $A,',
    'con acabado $C al 100 %%de la cara.\\',
    '\\P\\Curado de 7 días\\Se mide por m2\\',
    '|'
  ].join('\r\n'),
  // It calls another one, which is not in the file with those options.
  '~P|E04M$|\r\n\\ALTURA\\!2 2,5 m\\!3 3 m\\\r\n%H=ATOF($A)\r\nE04H%Aaa:%H/10:1\r\nE04Hbaa:%H/10\r\n|'
].join('\r\n');

const TARGET_BUDGET_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|synth||UTF-8||2|',
  '~K||6\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Obra de prueba A9|0|',
  '~D|OBRA##|C01#\\1\\1\\|',
  '~C|C01#||Estructura|0|',
  '~D|C01#|C01.01\\1\\10\\|',
  '~C|C01.01|m3|Hormigón de limpieza|90.00|',
  '~C|MO01|h|Oficial 1ª obra|20.00||1|'
].join('\r\n');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

console.log('t305 parametric prices (A9)');

test('BC3 ~P records read without unusedRecords warning and round-trip losslessly in writeBc3', () => {
  assert.equal(isBc3ParametricRecord('P'), true);
  assert.equal(isBc3ParametricRecord(' p '), true);
  assert.equal(isBc3ParametricRecord('G'), false);

  const first = parseBc3(toBytes(PARAM_BANK_BC3));
  assert.equal(first.warnings.some((w) => w.kind === 'unusedRecords'), false);
  const defs = parametricConceptsOf(first.budget);
  assert.equal(defs.length, 2);
  assert.equal(isParametricConcept(first.budget, 'E04H$'), true);
  assert.equal(isParametricConcept(first.budget, 'MO01'), false);

  // Round-trip through writeBc3 preserves rawRecords verbatim
  const written = writeBc3(first.budget);
  assert.deepEqual(written.warnings, []);
  const second = parseBc3(written.bytes);
  assert.equal(second.warnings.some((w) => w.kind === 'unusedRecords'), false);
  assert.deepEqual(second.budget.rawRecords, first.budget.rawRecords);
  assert.equal(parametricConceptsOf(second.budget).length, 2);
});

test('options, tables, conditions and texts of the standard, with the exact money of the breakdown', () => {
  const bankRead = mustRead(PARAM_BANK_BC3);
  const def = parametricOf(bankRead.budget, 'E04H$');
  assert.deepEqual([def.unreadable, def.comments, def.parameters.map((p) => [p.id, p.name, p.options.map((o) => o.letter + o.label).join()])], [
    null, ['El visto lleva encofrado'], [['A', 'Espesor del muro', 'a20 cm,b25 cm,c30 cm'], ['B', 'Tipo de hormigón', 'aHA-25,bHA-30'], ['C', 'Acabado', 'aNormal,bVisto']]
  ]);
  assert.deepEqual(defaultParametricSelection(def), { A: 1, B: 1, C: 1 });

  const ev1 = evaluateParametric(bankRead.budget, bankRead.amounts, def, { A: 1, B: 1, C: 1 });
  assert.equal(ev1.valid, true);
  assert.equal(ev1.code, 'E04Haaa');
  assert.equal(ev1.unit, 'm2');
  assert.equal(ev1.summary, 'Muro de hormigón armado HA-25 de 20 cm de espesor, acabado normal');
  assert.equal(ev1.text, 'Ejecución de muro HA-25 de 20 cm,\ncon acabado Normal al 100 %de la cara.');
  assert.equal(ev1.specText, 'Curado de 7 días\nSe mide por m2');
  // What is 0 is not in it.
  assert.deepEqual(ev1.breakdown.map((l) => l.code), ['MO01', 'MT_HA25', 'MT_ACERO', '%']);
  // MO01 = 1.2 * 25 = 30.00; MT_HA25 = 0.21 * 82 = 17.22; MT_ACERO = 18 * 1.45 = 26.10; 73.32, and 2 % is 1.47.
  assert.equal(ev1.directCost, 74.79);
  assert.equal(ev1.unitPrice, 74.79);

  const ev2 = evaluateParametric(bankRead.budget, bankRead.amounts, def, { A: 3, B: 2, C: 2 });
  assert.equal(ev2.code, 'E04Hcbb');
  assert.deepEqual(ev2.breakdown.map((l) => [l.code, l.factor, l.yield]), [['MO01', 1, 1.4], ['MT_HA30', 1, 0.315], ['MT_ACERO', 1, 30], ['MT_ENCOF', 2, 1], ['%', 1, 0.02]]);
  // 35 + 30.24 + 43.5 + 25 = 133.74, and 2 % is 2.67.
  assert.equal(ev2.unitPrice, 136.41);

  const invalid = evaluateParametric(bankRead.budget, bankRead.amounts, def, { A: 1, B: 2, C: 2 });
  assert.deepEqual([invalid.valid, invalid.invalidReason, invalid.unitPrice], [false, 'No hay visto de esos', 0]);
});

test('the example of the standard: a simple price, out of a table', () => {
  // Annex 2 of FIEBDC-3/2020, as it is printed there.
  const r = mustRead([
    '~V|x|FIEBDC-3/2020|t||UTF-8||1|', '~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|', '~C|R##||Obra|0|', '~D|R##|PBPLMC$\\1\\1\\|',
    '~C|PBPLMC$|ud|Ladrillo cerámico macizo de tejar 20x10 cm|0|02062021|3|',
    ['~P|PBPLMC$|', '\\ESPESOR (cm)\\3\\4\\5\\6\\', '%M= ATOF($A)', '#Matriz definición de precios', '%N(4)= 1,2,3,4', '%L=0.20*0.10*%M', '%K=%L*1800', '%J=%K*2.63', '#SENTENCIA DE PRECIO', '::%N(%A)',
      '#SENTENCIAS DE SUSTITUCIÓN', '\\RESUMEN\\Ladrillo cerámico macizo de tejar 20x10x$A cm\\', '#Información coste energético ce', '\\ce\\%I', '#Información eCO2', '\\eCO2\\%J', '\\ler\\%H', '\\m\\%K', '|'].join('\r\n')
  ].join('\r\n'));
  const def = parametricOf(r.budget, 'PBPLMC$');
  const all = [1, 2, 3, 4].map((A) => evaluateParametric(r.budget, r.amounts, def, { A }));
  assert.deepEqual(all.map((e) => [e.code, e.unitPrice, e.summary.slice(-9)]), [['PBPLMCa', 1, '20x10x3 cm'.slice(-9)], ['PBPLMCb', 2, '20x10x4 cm'.slice(-9)], ['PBPLMCc', 3, '20x10x5 cm'.slice(-9)], ['PBPLMCd', 4, '20x10x6 cm'.slice(-9)]]);
  assert.equal(all[0].valid, true);
});

test('one that calls others: they are worked out too, and go in with it', () => {
  const bankRead = mustRead(PARAM_BANK_BC3);
  const targetRead = mustRead(TARGET_BUDGET_BC3);
  const def = parametricOf(bankRead.budget, 'E04M$');
  // `!2` and `!3` are what its code says, and here there is no wall `E04H2aa`.
  const wrong = evaluateParametric(bankRead.budget, bankRead.amounts, def, { A: 1 });
  assert.deepEqual([wrong.code, wrong.missingChildren], ['E04M2', ['E04H2aa']]);
  // 2.5 / 10 of the second wall: 1.3 * 25 + 0.263 * 82 + 24 * 1.45 = 32.5 + 21.57 + 34.8 = 88.87, and 2 % is 1.78.
  assert.deepEqual(wrong.breakdownPreview.map((l) => [l.code, l.yield, l.price, l.missing]), [['E04H2aa', 0.25, 0, true], ['E04Hbaa', 0.25, 90.65, false]]);
  assert.deepEqual(Object.keys(wrong.generated).sort(), ['%', 'E04Hbaa']);
  const prep = prepareParametricInsert(targetRead.budget, targetRead.amounts, bankRead.budget, bankRead.amounts, wrong, 1);
  const edited = editBudget(targetRead, prep.buildChange('C01', 1));
  assert.equal(edited.budget.concepts.E04Hbaa.breakdown.length, 4);
});

test('what is not understood gives no price, and says where', () => {
  const one = (...body) => {
    const r = mustRead(['~V|x|FIEBDC-3/2020|t||UTF-8||1|', '~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|', '~C|R##||Obra|0|', '~D|R##|X$\\1\\1\\|', '~C|X$|u|x $A|7|', '~C|M|h|m|20|', ['~P|X$|', '\\ANCHO\\10\\20\\', ...body, '|'].join('\r\n')].join('\r\n'));
    return [r, evaluateParametric(r.budget, r.amounts, parametricOf(r.budget, 'X$'), { A: 1 })];
  };
  for (const bad of ['M:0,5', 'M:0.5 0.7', 'M:%Z', 'M:kilos', 'M:1/0', 'M:%N(3)', 'M:FOO(1)', 'M:(1', 'M:"a"', '%F=%A(2)', '::1/(%A-1)', 'M%Z:1', 'M\\1\\0.5\\']) {
    const [r, e] = one('%N(2)=1,2', bad);
    assert.deepEqual([bad, e.valid, e.unitPrice, e.unreadable], [bad, false, 0, bad]);
    assert.equal(prepareParametricInsert(r.budget, r.amounts, r.budget, r.amounts, e).buildChange('', 0), null);
  }
  const price = (...body) => one(...body)[1].unitPrice;
  assert.equal(price('M:0.5'), 10);
  assert.equal(price('::12.5', 'M:0.5'), 12.5, 'a price that is written goes first');
  assert.equal(price('%F=1'), 7, 'with neither, that of its concept');
  assert.equal(one('%F=1')[1].summary, 'x 10');
  assert.equal(price('::2+3*2^2-6/3'), 12);
  assert.equal(price('::10*!(%A=b)+(1>2 @ 2<>3)'), 11);
  assert.equal(price('::ROUND(SIN(30)*COS(60),2)+INT(2.9)+ABS(-1)+SQRT(4)'), 5.25);
  assert.equal(price('%V(2,3)=1,2,3,4,5,6', '::%V(2,1)*10+%V(1,3)'), 43);
  assert.equal(price('::(0.1+0.2=0.3)*5'), 5);
  assert.equal(price('%N(2)=1,2', '%N(2)=9', '::%N(1)+%N(2)'), 10, 'one place of a table');
  assert.equal(price('%%:0.1', 'M:1'), 22);
  // One that calls itself.
  assert.equal(one('X%A:1')[1].valid, false);
});

test('the parameters of the whole work, and what only a program of its maker can work out', () => {
  const r = mustRead(['~V|x|FIEBDC-3/2020|t||UTF-8||1|', '~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|', '~C|R##||Obra|0|', '~D|R##|X$\\1\\1\\Y$\\1\\1\\|', '~C|X$|u|x|0|', '~C|Y$|u|y|0|',
    '~P||\r\n\\ZONA\\Costa\\Sierra\\\r\n%Z=1+0.1*(%O=b)\r\n|', '~P|X$|\r\n\\ANCHO\\10\\20\\\r\n::100*%Z*%A\r\n|', '~P|Y$||'].join('\r\n'));
  assert.deepEqual(parametricConceptsOf(r.budget).map((d) => d.code), ['X$']);
  const def = parametricOf(r.budget, 'X$');
  assert.deepEqual(def.parameters.map((p) => p.id), ['A', 'O']);
  const e = evaluateParametric(r.budget, r.amounts, def, { A: 2, O: 2 });
  assert.deepEqual([e.code, e.unitPrice], ['Xb', 220]);
});

test('applies target indirect costs, detects resource conflicts, inserts in 1 undo step and round-trips BC3', () => {
  const bankRead = mustRead(PARAM_BANK_BC3);
  const targetRead = mustRead(TARGET_BUDGET_BC3);
  const def = parametricOf(bankRead.budget, 'E04H$');
  assert.ok(def);

  // Target has 6% indirect costs!
  const ev = evaluateParametric(bankRead.budget, bankRead.amounts, def, { A: 2, B: 1, C: 1 }, {
    budget: targetRead.budget,
    amounts: targetRead.amounts
  });
  assert.equal(ev.valid, true);
  assert.equal(ev.code, 'E04Hbaa');
  assert.ok(ev.indirectCost > 0);
  assert.equal(ev.unitPrice, Number((ev.directCost + ev.indirectCost).toFixed(2)));

  // Target already has MO01 at 20.00 EUR vs bank MO01 at 25.00 EUR -> conflict detected
  const prep = prepareParametricInsert(
    targetRead.budget,
    targetRead.amounts,
    bankRead.budget,
    bankRead.amounts,
    ev,
    12.5
  );
  assert.equal(prep.conflicts.length, 1);
  assert.equal(prep.conflicts[0].targetCode, 'MO01');
  assert.equal(prep.conflicts[0].targetPrice, 20);
  assert.equal(prep.conflicts[0].bankPrice, 25);

  // Insert using 'rename' so existing MO01 stays untouched and generated item gets exact bank price + target indirect
  const change = prep.buildChange('C01', 1, { MO01: 'rename' });
  assert.ok(change);
  const edited = editBudget(targetRead, change);
  const afterAmounts = budgetAmounts(edited.budget, targetRead.amounts.basis);
  const inserted = edited.budget.root.children[0].children.find((c) => c.code === 'E04Hbaa');
  assert.ok(inserted);
  assert.equal(inserted.quantity, 12.5);
  assert.equal(afterAmounts.items.get(inserted.id)?.price, ev.unitPrice);
  assert.equal(edited.budget.concepts['MO01'].prices[0], 20);

  // Save and re-read BC3: exact PEM agreement!
  const written = writeBc3(edited.budget);
  const reRead = mustRead(written.bytes);
  assert.equal(reRead.amounts.pem, afterAmounts.pem);
  assert.equal(reRead.amounts.total, afterAmounts.total);
});

console.log(`t305: ${passed} passed`);
