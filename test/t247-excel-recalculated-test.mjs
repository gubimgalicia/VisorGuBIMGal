// The Excel file of a budget, calculated again: what a program that opens it works out must be what was
// written, cell by cell. Run: node --experimental-strip-types test/t247-excel-recalculated-test.mjs
// With OUT=<folder> it also leaves the files there, to open them in Excel.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { buildBudgetExcelSheets, exportBudgetExcel } = await import('../src/domain/cost/budgetExcel.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { MAX_FORMULA_LENGTH } = await import('../src/domain/spreadsheet/xlsxWriter.ts');
const { roundTo } = await import('../src/domain/cost/measurement.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { closeCertification } = await import('../src/domain/cost/certification.ts');
const { movedCertifications } = await import('../src/domain/cost/budgetStep.ts');
const E = await import('../src/domain/cost/editBudget.ts');

let passed = 0;
async function test(name, fn) {
  try { await fn(); } catch (err) { console.log(`FAIL ${name}\n     ${err.stack.slice(0, 900)}`); return; }
  passed++;
  console.log(`  ok  ${name}`);
}
const open = (text) => {
  const result = readBudget(typeof text === 'string' ? Uint8Array.from(text, (c) => c.charCodeAt(0)) : text);
  assert.ok(result.ok);
  return result.value;
};

// --- What Excel does ---------------------------------------------------------

const FUNCTIONS = {
  SUM: (args) => args.flat().reduce((sum, v) => sum + (typeof v === 'number' ? v : 0), 0),
  COUNT: (args) => args.flat().filter((v) => typeof v === 'number').length,
  ROUND: ([n, d]) => (assert.ok(d !== undefined, 'ROUND needs two arguments'), roundTo(num(n), num(d))),
  ABS: ([n]) => Math.abs(num(n)),
  INT: ([n]) => Math.floor(num(n)),
  TRUNC: ([n]) => Math.trunc(num(n)),
  SQRT: ([n]) => Math.sqrt(num(n))
};
const num = (v) => (Array.isArray(v) ? num(v[0]) : v === '' || v === undefined ? 0 : typeof v === 'number' ? v : assert.fail(`not a number: ${v}`));
const column = (letters) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Every formula of the workbook, calculated from what was typed and not from what is written next to it. */
function recalculated(sheets) {
  const byName = new Map(sheets.map((s) => [s.name, { ...s, offset: s.headers.length > 0 ? 2 : 1 }]));
  const memo = new Map();
  const cell = (name, ref) => {
    const [, letters, row] = /^([A-Z]+)(\d+)$/.exec(ref.replaceAll('$', ''));
    const sheet = byName.get(name);
    assert.ok(sheet, `sheet ${name}`);
    return at(sheet, column(letters), Number(row) - sheet.offset);
  };
  const at = (sheet, c, r) => {
    const input = sheet.rows[r]?.[c];
    const spec = typeof input === 'object' && input !== null ? input : { value: input };
    if (!spec.formula || spec.formula.length > MAX_FORMULA_LENGTH) return spec.value ?? '';
    const key = `${sheet.name}!${c},${r}`;
    if (!memo.has(key)) memo.set(key, evaluate(spec.formula, sheet.name));
    return memo.get(key);
  };
  const evaluate = (formula, name) => {
    const tokens = formula.match(/'(?:[^']|'')*'!|\$?[A-Z]+\$?\d+|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+|[A-Z]+|""|\S/g);
    let i = 0;
    const take = (t) => tokens[i] === t && !!++i;
    const need = (t) => assert.ok(take(t), `${formula}: "${t}" was expected at ${tokens.slice(i).join('')}`);
    const equal = () => {
      const left = sum();
      return take('=') ? (left === '' ? '' : left) === sum() || undefined : left;
    };
    const sum = () => {
      let v = product();
      while (tokens[i] === '+' || tokens[i] === '-') v = tokens[i++] === '+' ? num(v) + num(product()) : num(v) - num(product());
      return v;
    };
    const product = () => {
      let v = power();
      while (tokens[i] === '*' || tokens[i] === '/') v = tokens[i++] === '*' ? num(v) * num(power()) : num(v) / num(power());
      return v;
    };
    const power = () => {
      let v = signed();
      while (take('^')) v = num(v) ** num(signed());
      return v;
    };
    // In Excel the sign goes before the power: -2^2 is 4.
    const signed = () => (take('-') ? -num(signed()) : take('+') ? signed() : atom());
    const atom = () => {
      const token = tokens[i++];
      if (token === '(') {
        const v = equal();
        need(')');
        return v;
      }
      if (token === '""') return '';
      if (/^[\d.]/.test(token)) return Number(token);
      let sheet = name;
      let ref = token;
      if (token.endsWith('!')) {
        sheet = token.slice(1, -2).replaceAll("''", "'");
        ref = tokens[i++];
      }
      if (/^\$?[A-Z]+\$?\d+$/.test(ref)) {
        if (!take(':')) return cell(sheet, ref);
        const [from, to] = [ref, tokens[i++]].map((r) => /([A-Z]+)\$?(\d+)/.exec(r));
        const found = [];
        for (let r = Number(from[2]); r <= Number(to[2]); r++)
          for (let c = column(from[1]); c <= column(to[1]); c++) found.push(at(byName.get(sheet), c, r - byName.get(sheet).offset));
        return found;
      }
      assert.ok(take('('), `${formula}: ${token}`);
      if (token === 'IF') {
        const start = i;
        const test = equal();
        assert.ok(i > start);
        need(',');
        // Only one of the two is worked out: the other may divide by zero.
        const results = [equal()];
        need(',');
        results.push(equal());
        need(')');
        return test === true ? results[0] : results[1];
      }
      assert.ok(FUNCTIONS[token], `${formula}: ${token}`);
      const args = [equal()];
      while (take(',')) args.push(equal());
      need(')');
      return FUNCTIONS[token](args);
    };
    const value = equal();
    assert.equal(i, tokens.length, `${formula}: ${tokens.slice(i).join('')}`);
    return value;
  };
  return at;
}

const nameOf = (i) => String.fromCharCode(65 + i);
/** Returns how many formulas there are. */
function check(read, options = {}, what = '') {
  const { sheets } = buildBudgetExcelSheets(read.budget, read.amounts, { locale: 'es', ...options });
  const at = recalculated(sheets.map((s) => ({ ...s, byName: undefined })));
  const wrong = [];
  let formulas = 0;
  for (const sheet of sheets) {
    const offset = sheet.headers.length > 0 ? 2 : 1;
    sheet.rows.forEach((row, r) =>
      row.forEach((input, c) => {
        if (typeof input !== 'object' || !input?.formula) return;
        formulas++;
        const now = num(at({ ...sheet, offset }, c, r));
        if (!(Math.abs(now - num(input.value)) < 1e-9)) wrong.push(`${sheet.name}!${nameOf(c)}${r + offset} ${input.formula} = ${now}, written ${input.value}`);
      })
    );
  }
  assert.deepEqual(wrong.slice(0, 5), [], `${what}: ${wrong.length} cells`);
  return formulas;
}

// --- Budgets -----------------------------------------------------------------

const HEAD = '~V|x|FIEBDC-3/2020|p||ANSI||2|~K||2\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const withLines = (lines, total, price = 1000) =>
  `${HEAD}~C|O##||Obra|0|~D|O##|C#\\1\\1\\|~C|C#||Uno|0|~D|C#|A\\1\\${total}\\|~C|A|m2|Suelo|${price}|~M|C#\\A|1\\1\\|${total}|${lines}|`;
const PERCENTS =
  `${HEAD}~C|O##||Obra|0|~D|O##|C1#\\1\\1\\C2#\\1\\1\\%SS\\1\\0.02\\|~C|C1#||Uno|0|~D|C1#|A\\1\\10\\B\\1.05\\4.33\\%GG\\1\\0.035\\|~C|C2#||Dos|0|~D|C2#|A\\1\\3\\B\\1\\-2\\|` +
  `~C|A|m2|Suelo|20.37|~C|B|m3|Hormigon|101.13|~C|%GG|%|Gastos|0|~C|%SS|%|Seguridad|0|`;

await test('a sign before a power, a negative whole number and the other formulas give the same in Excel', () => {
  const formulas = ['-a^2', '-a^2+20', '2*-b^2+30', 'a^-1', '2^3^2', '-(a)^2+9', 'INT(-a*1.5)+9', 'ABS(-a)', 'ROUND(a/3,1)', 'SQRT(b)', 'P*a', 'SIN(30)*a', '1.5e1+a', 'a--b', '-a*-b', '+a^2'];
  for (const formula of formulas) {
    const read = open(withLines('3\\x\\2\\5\\\\\\', 1));
    const item = read.budget.root.children[0].children[0];
    const { budget } = E.editBudget(read, { do: 'lines', id: item.id, lines: [{ kind: 'formula', comment: '', formula, guids: [], dims: [2, 5, null, null] }] });
    check({ budget, amounts: budgetAmounts(budget, read.amounts.basis) }, {}, formula);
  }
});

await test('a formula that cannot be calculated is not written: Excel would refuse the whole file', () => {
  for (const formula of ['a b', '(a', 'a*', 'ROUND(a)', 'a^', '1/0', 'x+1', 'a)', '2a', '']) {
    const read = open(withLines(`3\\${formula}\\2\\5\\\\\\1\\\\3\\\\\\\\`, 3));
    check(read, {}, formula);
  }
});

await test('a measurement that is not what its lines add up to keeps its money', () => {
  // The file says 10.01 and its lines, 10.00: at 1000 EUR, ten euros.
  for (const total of [10.01, 10.02, 9.99, 10, 12]) {
    const read = open(withLines('1\\\\2\\5\\\\\\', total));
    check(read, {}, `total ${total}`);
  }
});

await test('percentages of a whole work, in a report of only some chapters', () => {
  const read = open(PERCENTS);
  const ids = read.budget.root.children.map((c) => c.id);
  assert.ok(read.amounts.percentItems.size === 2);
  check(read);
  for (const chapterIds of [[ids[0]], [ids[1]], [ids[2]], [ids[0], ids[2]], [ids[1], ids[2]]]) check(read, { chapterIds }, String(chapterIds));
  const certification = { number: 2, date: '2027-02-28', quantities: Object.fromEntries([...read.amounts.items.keys()].map((id) => [id, read.amounts.percentItems.has(id) ? 0.01 : 2.5])) };
  const previousCertification = { number: 1, date: '2027-01-31', quantities: { [`${ids[0]}/A`]: 1.33 } };
  check(read, { certification, previousCertification }, 'certified');
  check(read, { certification, previousCertification, chapterIds: [ids[1], ids[2]] }, 'certified, some chapters');
});

await test('thousands of chapters do not make a formula longer than Excel takes', () => {
  const codes = Array.from({ length: 3000 }, (_, i) => `C${i}#`);
  const read = open(
    `${HEAD}~C|O##||Obra|0|~D|O##|${codes.map((c) => `${c}\\1\\1\\`).join('')}|~C|A|m2|Suelo|20.37|~C|B|m2|Techo|3.11|` +
      codes.map((c) => `~C|${c}||x|0|~D|${c}|A\\1\\1.5\\B\\1\\2\\|`).join('')
  );
  check(read);
});

function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { next, int: (n) => Math.floor(next() * n), of: (list) => list[Math.floor(next() * list.length)] };
}
const leavesIn = (item) => (item.chapter ? item.children.flatMap(leavesIn) : [item]);

await test('any budget, whole or in part, with its certifications', async () => {
  let formulas = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const r = random(seed);
    let now = open(PERCENTS);
    const n = (d = 2) => roundTo((r.next() - 0.15) * 10 ** r.int(4), d);
    let certifications = [];
    const edit = () => {
      const items = [...now.amounts.items.keys()].filter((id) => id !== now.budget.root.id);
      const leaves = leavesIn(now.budget.root).filter((l) => !now.amounts.percentItems.has(l.id));
      const id = r.of(leaves)?.id ?? '';
      const chapter = r.of(now.budget.root.children.filter((c) => c.chapter)) ?? now.budget.root;
      const line = () => ({
        kind: r.of(['normal', 'normal', 'formula', 'partial', 'cumulative']), comment: 'x', guids: [],
        formula: r.of(['a*b', '-a^2+b', 'INT(-b)', 'a b', 'ROUND(a/7,2)*c', '(a+b)*c/d', 'ABS(a)-P']), dims: [0, 1, 2, 3].map(() => (r.next() < 0.3 ? null : n(3)))
      });
      const change = r.of([
        { do: 'price', id, price: n() },
        { do: 'quantity', id, quantity: n(3) },
        { do: 'factor', id, factor: r.of([1, 1.05, 0.333]) },
        { do: 'lines', id, lines: Array.from({ length: 1 + r.int(6) }, line) },
        { do: 'add', parent: chapter.id, at: r.int(4), chapter: r.next() < 0.3, price: n(), quantity: n() },
        { do: 'delete', ids: [r.of(items)] },
        { do: 'move', ids: [r.of(items)], parent: chapter.id, at: r.int(3) },
        { do: 'general', rates: { discount: r.int(9), vat: r.of([10, 21, 0]), overhead: r.of([13, 0, 9.5]) } }
      ]);
      try {
        const { budget, ids } = E.editBudget(now, change);
        now = { ...now, budget, amounts: budgetAmounts(budget, now.amounts.basis) };
        certifications = movedCertifications(certifications, ids).list;
      } catch (err) {
        if (!(err instanceof E.EditError)) throw err;
      }
    };
    for (let i = 0; i < 12; i++) edit();
    const certified = (number, part) => ({
      number, date: '2027-01-31',
      quantities: Object.fromEntries(leavesIn(now.budget.root).filter(() => r.next() < 0.7).map((l) => [l.id, now.amounts.percentItems.has(l.id) ? roundTo(l.quantity * part, 3) : roundTo(l.quantity * part, 2)]))
    });
    certifications = [certified(1, 0.3), certified(2, 0.8)];
    // Closed or not, and with other changes after that.
    for (let i = 0; i < r.int(3); i++) certifications = certifications.map((c, n) => (n === i ? closeCertification(now.budget, now.amounts, c) : c));
    for (let i = 0; i < r.int(6); i++) edit();
    const chapters = now.budget.root.children.filter(() => r.next() < 0.7).map((c) => c.id);
    const options = {
      certification: certifications[1], previousCertification: r.next() < 0.7 ? certifications[0] : null,
      ...(r.next() < 0.5 && chapters.length > 0 ? { chapterIds: chapters } : {}), includeMeasurements: r.next() < 0.8
    };
    formulas += check(now, options, `seed ${seed}`);
    if (process.env.OUT && seed <= 40) writeFileSync(path.join(process.env.OUT, `random-${seed}.xlsx`), await exportBudgetExcel(now.budget, now.amounts, { locale: 'es', ...options }));
  }
  assert.ok(formulas > 10000, `${formulas} formulas`);
});

await test('the example building and real files', async () => {
  const files = [new URL('./fixtures/generated/building-5d.bc3', import.meta.url)];
  const dir = new URL('./models/bc3/', import.meta.url);
  if (existsSync(dir)) files.push(...readdirSync(dir).filter((n) => n.endsWith('.bc3')).map((n) => new URL(n, dir)));
  for (const file of files) {
    const read = open(new Uint8Array(readFileSync(file)));
    const name = path.basename(file.pathname);
    const certification = { number: 1, date: '2027-01-31', quantities: Object.fromEntries(leavesIn(read.budget.root).map((l, i) => [l.id, i % 3 === 0 ? l.quantity : 0])) };
    console.log(`      ${name}: ${check(read, { certification }, name)} formulas`);
    if (process.env.OUT) writeFileSync(path.join(process.env.OUT, `${name}.xlsx`), await exportBudgetExcel(read.budget, read.amounts, { locale: 'es', certification }));
  }
});

await test('on paper, a percentage and a yield are the ones that multiply', () => {
  const read = open(
    `${HEAD}~C|O##||Obra|0|~D|O##|C1#\\1\\1\\C2#\\1\\1\\|~C|C1#||Uno|0|~D|C1#|S#\\1\\1\\%GG\\1\\0.0125\\|~C|C2#||Dos|0|~D|C2#|T#\\1\\1\\|~C|S#||Primero|0|~D|S#|A\\1\\10\\|~C|T#||Segundo|0|~D|T#|A\\1\\3\\|` +
      '~C|A|m2|Suelo|20|~D|A|MO\\1\\0.01255\\%CI\\1\\0.0275\\|~C|MO|h|Oficial|1000|~C|%CI|%|Medios|0|~C|%GG|%|Gastos|0|'
  );
  const textOf = (kind, more = {}) => budgetReportToSvgPages(read.budget, read.amounts, { kind, paper: 'A4', orientation: 'portrait', locale: 'es', ...more }).pages.join('');
  assert.match(textOf('budget'), />1,25 %</);
  assert.match(textOf('priceJustification'), />0,01255</);
  assert.match(textOf('priceJustification'), />2,75 %</);
});

console.log(`t247: ${passed} passed`);
