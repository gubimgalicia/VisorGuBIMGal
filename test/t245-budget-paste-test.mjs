// What is pasted into the budget: tables of Excel, items of other budgets, and texts that are neither.
// Run: node --experimental-strip-types test/t245-budget-paste-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const E = await import('../src/ui/components/cost/editText.ts');
const { parseAmount } = await import('../src/ui/components/cost/costFormat.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { clipOf, editBudget, sumOfLines } = await import('../src/domain/cost/editBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { setLocale } = await import('../src/shared/i18n/index.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const ES = 'es-ES';
const decimals = { quantity: 2, lineQuantity: 2 };
const at = (row = 0, column = 0) => ({ row, column });
const line = (comment, ...dims) => ({ kind: 'normal', comment, guids: [], dims: [...dims, null, null, null, null].slice(0, 4) });

test('cells with quotes, line breaks, inches and an empty end', () => {
  assert.deepEqual(E.cellsOf('a\t"b\nc ""d"""\r\n3/4"\t"x"y\r\n'), [['a', 'b\nc "d"'], ['3/4"', '"x"y']]);
  assert.deepEqual(E.cellsOf('\t\n'), [['', '']]);
  assert.deepEqual(E.cellsOf(''), []);
  const table = [['a "b"', 'c\nd', '1,5'], ['', 'x\ty', '"']];
  assert.deepEqual(E.cellsOf(E.textOfCells(table)), table);
});

test('a table of Excel: Spanish figures, its titles, and the partial that Excel worked out', () => {
  const text = 'Comentario\tUds.\tLargo\tAncho\tAlto\tParcial\r\nEje 1\t2\t1.250,5\t0,3\t\t750,3\r\nEje 2\t1\t3\t\t\t3\r\n';
  const { lines, count, left } = E.pasteLines([], at(), text, ES);
  assert.deepEqual(lines, [line('Eje 1', 2, 1250.5, 0.3), line('Eje 2', 1, 3)]);
  assert.deepEqual([count, left], [2, 1]);
  assert.equal(sumOfLines(lines, { decimals }), 753.3);
});

test('one figure that is not: nothing is pasted, and it is said where', () => {
  assert.deepEqual(E.pasteLines([], at(), 'a\t1\nb\tdos\n', ES), { row: 2, text: 'dos' });
  assert.deepEqual(E.pasteLines([], at(), 'Zona\tUds\na\t1\nb\t#REF!\n', ES), { row: 3, text: '#REF!' });
  // Not taken for a title: it is the only row.
  assert.deepEqual(E.pasteLines([], at(), 'a\tx', ES), { row: 1, text: 'x' });
});

test('over other lines, from any cell: what is out of the table stays', () => {
  const guid = '2Bc35DGubim00000000001';
  const lines = [{ ...line('uno', 1, 2, 3, 4), guids: [guid] }, line('dos', 5), { kind: 'partial', comment: 'S', guids: [], dims: [null, null, null, null] }];
  const pasted = E.pasteLines(lines, at(0, 2), '7\t8\n9\t\n1\t1', ES).lines;
  assert.deepEqual(pasted[0], { ...line('uno', 1, 7, 8, 4), guids: [guid] });
  assert.deepEqual(pasted[1].dims, [5, 9, null, null]);
  assert.equal(pasted[2].kind, 'normal', 'a subtotal with figures is a line');
  assert.equal(lines[0].dims[1], 2, 'the ones of before are not touched');
  const formula = [{ kind: 'formula', comment: 'a*b', formula: 'a*b', guids: [], dims: [1, 2, null, null] }];
  assert.equal(E.pasteLines(formula, at(), 'a*2', ES).lines[0].formula, 'a*2');
});

test('a figure offered to be typed over is read as the same figure, in the three languages', () => {
  for (const [locale, tag] of [['es', 'es-ES'], ['gl', 'gl-ES'], ['en', 'en-GB']]) {
    setLocale(locale);
    for (const value of [0, 0.5, 1234.567, 1234567.8, -12.5, 0.001, 1000, 86.88, 0.0375]) assert.equal(parseAmount(E.numberText(value), tag), value, `${locale} ${E.numberText(value)}`);
  }
  setLocale('es');
});

test('items through the clipboard of the system: another budget gives them the same amounts', () => {
  const bytes = (text) => new TextEncoder().encode(text);
  const from = readBudget(
    bytes('~V|x|FIEBDC-3/2020|p||UTF-8||2|~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|~C|R##||Uno|0|~D|R##|A#\\1\\1\\|~C|A#||a|~D|A#|P\\1.05\\100\\Q\\1\\50\\|' +
      '~C|P|m2|Suelo de Ø3|21.5|~D|P|M\\1\\2\\N\\1\\0.5\\|~C|M|h|Mano|10|~C|N|kg|Cola|3|~C|Q|m|Rodapié|4|~T|P|Texto largo|~M|A#\\Q||50|\\Zona\\2\\25\\\\\\|')
  ).value;
  const clip = clipOf(from.budget, ['A']);
  const text = E.clipToBc3(clip, from.budget);
  assert.ok(E.isBc3Text(text));
  const back = E.clipFromBc3(text);
  const to = readBudget(bytes('~V|x|FIEBDC-3/2020|p||UTF-8||2|~C|T##||Dos|0|~D|T##|B#\\1\\1\\|~C|B#||b|~D|B#|S\\1\\1\\|~C|S|ud|s|7|')).value;
  const { budget } = editBudget(to, { do: 'insert', parent: '', at: 1, clip: back, conflict: 'rename' });
  const amounts = budgetAmounts(budget);
  assert.equal(amounts.pem, from.amounts.pem + 7);
  assert.equal(budget.concepts.P.text, 'Texto largo');
  assert.equal(budget.root.children[1].children[1].lines[0].comment, 'Zona');
  for (const nothing of ['~V|x|', '~C|', 'hola', '', '~D|A#|A#\\1\\1\\|']) assert.equal(E.isBc3Text(nothing) && E.clipFromBc3(nothing)?.items.length > 0, false, nothing);
  const table = E.cellsOf(E.clipToTable(clip, from.budget, from.amounts));
  assert.deepEqual(table[1].slice(0, 3), ['P', 'm2', 'Suelo de Ø3']);
});

console.log(`t245: ${passed} passed`);
