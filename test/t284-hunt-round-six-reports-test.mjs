// What the reports of safety and maintenance say, as it is read on paper (round 6 of `docs/25_5d_bug_hunt.md`).
// Run: node --experimental-strip-types test/t284-hunt-round-six-reports-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { budgetReportToPdf } = await import('../src/ui/viewer/budgetPdf.ts');
const { suggestSafetyStudy } = await import('../src/domain/cost/safetyHealth.ts');
const { suggestMaintenancePlan } = await import('../src/domain/cost/maintenanceManual.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const FILE = '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|~C|R##||Obra||~D|R##|C#\\1\\1\\|~C|C#||Estructura||~D|C#|P\\1\\1000\\|~C|P|m3|Hormigon en estructura y fachada|100|';
const LONG = `Barandilla de seguridad con pasamanos, liston intermedio y rodapie, en todo el perimetro de cada forjado, con sus montajes y desmontajes ULTIMA`;
const bare = readBudget(Uint8Array.from(FILE, (c) => c.charCodeAt(0))).value;
let read = bare;
const put = (rows) => {
  const { budget } = editBudget(read, { do: 'extras', rows });
  read = { ...read, budget };
};
put(suggestSafetyStudy(read, 'es').rows);
put(suggestMaintenancePlan(read, 'es').rows);
for (const [table, name] of [['safety', 'measure'], ['maintenance', 'task']]) {
  const [key, row] = Object.entries(read.budget.extras[table]).find(([, r]) => typeof r.title === 'string') ?? [];
  assert.ok(key, `${table} has some ${name}`);
  put([[table, key, { ...row, title: LONG }]]);
}
const options = (kind, locale = 'es') => ({ kind, locale, paper: 'A4', orientation: 'portrait', header: {} });
const textOf = (kind, locale) =>
  budgetReportToSvgPages(read.budget, read.amounts, options(kind, locale)).pages.flatMap((svg) => [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]));
const sections = (texts) => texts.map((s) => /^(\d)\. /.exec(s)?.[1]).filter(Boolean).map(Number);

test('the sections are numbered in the order that they are in', () => {
  for (const locale of ['es', 'gl', 'en']) {
    assert.deepEqual(sections(textOf('safety', locale)), [1, 2, 3, 4], `safety ${locale}`);
    assert.deepEqual(sections(textOf('maintenance', locale)), [1, 2], `maintenance ${locale}`);
  }
});

test('a long description is whole, in several lines', () => {
  for (const kind of ['safety', 'maintenance']) assert.ok(textOf(kind).some((s) => s.includes('ULTIMA')), kind);
});

test('months are not metres, and one operation is not «1 operaciones»', () => {
  const texts = textOf('maintenance');
  assert.ok(texts.includes('Coste en 10 años'));
  assert.ok(textOf('safety').some((s) => /op\. · \d+ meses\)$/.test(s)));
  assert.ok(texts.some((s) => /^Cada \d+ meses$/.test(s)));
  assert.ok(!texts.some((s) => /^\d+m$/.test(s) || /\d operaciones/.test(s)));
});

test('the foot of the page says how the paper is in its language', () => {
  const foot = (locale) => Buffer.from(budgetReportToPdf(read.budget, read.amounts, options('safety', locale)).bytes).toString('latin1');
  assert.ok(foot('es').includes('A4 \\(Vertical\\)'));
  assert.ok(foot('gl').includes('A4 \\(Vertical\\)'));
  assert.ok(foot('en').includes('A4 \\(Portrait\\)'));
});

test('a long code is whole on a narrow page', () => {
  const code = 'EHL030-HA25-B20-IIA';
  const long = readBudget(Uint8Array.from(FILE.replaceAll('P\\1\\1000', `${code}\\1\\1000`).replace('~C|P|', `~C|${code}|`), (c) => c.charCodeAt(0))).value;
  for (const kind of ['measurements', 'budget', 'priceTable1', 'priceTable2', 'priceJustification', 'results']) {
    const { pages } = budgetReportToSvgPages(long.budget, long.amounts, options(kind));
    const text = pages.join('');
    assert.ok(text.includes(code), kind);
  }
});

console.log(`t284: ${passed} passed`);
