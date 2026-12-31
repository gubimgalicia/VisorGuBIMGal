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
  '~C|%MA|%|Medios auxiliares|0||0|',
  [
    '~P|E04H$|',
    '\\P Espesor del muro \\ 20 cm \\ 25 cm \\ 30 cm \\',
    '\\P Tipo de hormigón \\ HA-25 \\ HA-30 \\',
    '\\P Acabado \\ Normal \\ Visto \\',
    '\\A',
    'esp = a ? 0.20 : 0.25 : 0.30;',
    'acero = (a == 1) ? 18 : (a == 2) ? 24 : 30;',
    'mo = 0.8 + esp * 2;',
    '\\X a == 1 && b == 2 && c == 2 \\ No se admite hormigón HA-30 visto en espesor de 20 cm',
    '\\R Muro de hormigón armado $b de $a de espesor, acabado {LOWER(#c)}',
    '\\T Ejecución de muro de hormigón armado $b de $a (e={esp} m), con cuantía de acero de {acero} kg/m2 y acabado $c.',
    '\\C',
    'MO01 \\ 1 \\ mo \\',
    '{b == 1 ? "MT_HA25" : "MT_HA30"} \\ 1 \\ esp * 1.05 \\',
    'MT_ACERO \\ 1 \\ acero \\',
    'IF (c == 2) MT_ENCOF \\ 2 \\ 1.00 \\',
    '%MA \\ 1 \\ 0.02 \\',
    '|'
  ].join('\r\n'),
  [
    '~P|E04M$|',
    '\\P Altura libre (m) \\ [2.4..4.0:0.2=3.0] \\',
    '\\A',
    'rend = ROUND(a * 0.35, 3);',
    '\\R Tabique de altura $a m',
    '\\T Tabique interior ejecutado hasta altura libre de $a m.',
    '\\C',
    'MO01 \\ 1 \\ rend \\',
    'MT_ENCOF \\ 1 \\ 0 \\',
    '|'
  ].join('\r\n')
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

test('evaluates discrete options, FIEBDC-3 multi-way selector, nested ternary, IF lines and exact breakdown money', () => {
  const bankRead = mustRead(PARAM_BANK_BC3);
  const def = parametricOf(bankRead.budget, 'E04H$');
  assert.ok(def);
  assert.equal(def.parameters.length, 3);
  assert.deepEqual(defaultParametricSelection(def), { a: 1, b: 1, c: 1 });

  // Option a=1 (20 cm), b=1 (HA-25), c=1 (Normal) -> code E04Haaa
  const ev1 = evaluateParametric(bankRead.budget, bankRead.amounts, def, { a: 1, b: 1, c: 1 });
  assert.equal(ev1.valid, true);
  assert.equal(ev1.code, 'E04Haaa');
  assert.equal(ev1.unit, 'm2');
  assert.equal(ev1.summary, 'Muro de hormigón armado HA-25 de 20 cm de espesor, acabado normal');
  assert.match(ev1.text, /HA-25 de 20 cm \(e=0\.2 m\), con cuantía de acero de 18 kg\/m2 y acabado Normal/);
  // c=1 -> MT_ENCOF omitted (4 lines: MO01, MT_HA25, MT_ACERO, %MA)
  assert.deepEqual(ev1.breakdown.map((l) => l.code), ['MO01', 'MT_HA25', 'MT_ACERO', '%MA']);
  // Manual check: MO01 = 1.2 * 25 = 30.00; MT_HA25 = 0.21 * 82 = 17.22; MT_ACERO = 18 * 1.45 = 26.10; subtotal = 73.32; %MA 2% = 1.47 -> direct = 74.79
  assert.equal(ev1.directCost, 74.79);
  assert.equal(ev1.unitPrice, 74.79);

  // Option a=3 (30 cm), b=2 (HA-30), c=2 (Visto) -> code E04Hcbb, includes MT_ENCOF (factor 2 * yield 1)
  const ev2 = evaluateParametric(bankRead.budget, bankRead.amounts, def, { a: 3, b: 2, c: 2 });
  assert.equal(ev2.valid, true);
  assert.equal(ev2.code, 'E04Hcbb');
  assert.deepEqual(ev2.breakdown.map((l) => l.code), ['MO01', 'MT_HA30', 'MT_ACERO', 'MT_ENCOF', '%MA']);
  assert.ok(ev2.unitPrice > ev1.unitPrice);

  // Constraint \X rejects a=1, b=2, c=2
  const invalid = evaluateParametric(bankRead.budget, bankRead.amounts, def, { a: 1, b: 2, c: 2 });
  assert.equal(invalid.valid, false);
  assert.match(invalid.invalidReason ?? '', /No se admite hormigón HA-30 visto/);
});

test('evaluates numeric range parameters and omits zero-yield breakdown lines', () => {
  const bankRead = mustRead(PARAM_BANK_BC3);
  const def = parametricOf(bankRead.budget, 'E04M$');
  assert.ok(def);
  assert.equal(def.parameters[0].kind, 'range');
  assert.equal(def.parameters[0].range?.defaultValue, 3.0);

  const ev = evaluateParametric(bankRead.budget, bankRead.amounts, def, { a: 3.4 });
  assert.equal(ev.valid, true);
  assert.equal(ev.code, 'E04M3_4');
  // MT_ENCOF had yield 0 -> omitted
  assert.deepEqual(ev.breakdown.map((l) => l.code), ['MO01']);
  assert.equal(ev.breakdown[0].yield, 1.19);
  assert.equal(ev.unitPrice, 29.75);
});

test('applies target indirect costs, detects resource conflicts, inserts in 1 undo step and round-trips BC3', () => {
  const bankRead = mustRead(PARAM_BANK_BC3);
  const targetRead = mustRead(TARGET_BUDGET_BC3);
  const def = parametricOf(bankRead.budget, 'E04H$');
  assert.ok(def);

  // Target has 6% indirect costs!
  const ev = evaluateParametric(bankRead.budget, bankRead.amounts, def, { a: 2, b: 1, c: 1 }, {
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

test('handles edge cases safely: division by zero, missing child concept, invalid constraint and code sanitization', () => {
  const edgeBc3 = [
    '~V|Test|FIEBDC-3/2020|t||UTF-8||1|',
    '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
    '~C|R##||Root|0|',
    '~D|R##|EDGE$\\1\\1\\|',
    '~C|EDGE$|u|Prueba límite|0|',
    [
      '~P|EDGE$|',
      '\\P Divisor \\ 0 \\ 2 \\',
      '\\N CODE#BAD|NAME~VERY_LONG_PARAMETRIC_CODE_123456',
      '\\A',
      'q = 10 / (a - 1);',
      '\\C',
      'NO_EXISTE \\ 1 \\ 1 + q \\',
      '|'
    ].join('\r\n')
  ].join('\r\n');

  const r = mustRead(edgeBc3);
  const def = parametricOf(r.budget, 'EDGE$');
  assert.ok(def);
  const ev = evaluateParametric(r.budget, r.amounts, def, { a: 1 });
  assert.equal(ev.valid, true);
  assert.equal(ev.code.length <= 20, true);
  assert.equal(/[#|~\s]/.test(ev.code), false);
  assert.equal(ev.warnings.some((w) => w.kind === 'divisionByZero'), true);
  assert.deepEqual(ev.missingChildren, ['NO_EXISTE']);
  assert.equal(Number.isFinite(ev.unitPrice), true);

  // Invalid constraint refuses to build change
  const bankRead = mustRead(PARAM_BANK_BC3);
  const targetRead = mustRead(TARGET_BUDGET_BC3);
  const invalidEv = evaluateParametric(bankRead.budget, bankRead.amounts, parametricOf(bankRead.budget, 'E04H$'), {
    a: 1,
    b: 2,
    c: 2
  });
  const invalidPrep = prepareParametricInsert(
    targetRead.budget,
    targetRead.amounts,
    bankRead.budget,
    bankRead.amounts,
    invalidEv
  );
  assert.equal(invalidPrep.buildChange('C01', 0), null);
});

console.log(`t305: ${passed} passed`);
