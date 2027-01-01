// Texts that were cut or spoke of records of the file (review of the interface, `docs/25_5d_bug_hunt.md`).
// Run: node --experimental-strip-types test/t286-hunt-ui-review-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { suggestSafetyStudy } = await import('../src/domain/cost/safetyHealth.ts');
const { suggestMaintenancePlan } = await import('../src/domain/cost/maintenanceManual.ts');
const { suggestQualityPlan } = await import('../src/domain/cost/qualityControl.ts');

const { writeXlsxWorkbook } = await import('../src/domain/spreadsheet/xlsxWriter.ts');
const { readZip } = await import('../src/domain/archive/zipArchive.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const FILE = '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|~C|R##||Obra||~D|R##|C#\\1\\1\\|~C|C#||Estructura||~D|C#|P\\1\\1000\\|~C|P|m3|Hormigon en estructura y fachada|100|';
const bare = readBudget(Uint8Array.from(FILE, (c) => c.charCodeAt(0))).value;
const readIn = (locale) => {
  let read = bare;
  for (const { rows } of [suggestSafetyStudy(read, locale), suggestMaintenancePlan(read, locale), suggestQualityPlan(read, locale)]) {
    read = { ...read, budget: editBudget(read, { do: 'extras', rows }).budget };
  }
  return read;
};
const textOf = (read, kind, locale) =>
  budgetReportToSvgPages(read.budget, read.amounts, { kind, locale, paper: 'A4', orientation: 'portrait', header: {} }).pages
    .flatMap((svg) => [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]));

test('what the app itself proposes is not cut in the tables', () => {
  for (const locale of ['es', 'gl', 'en']) {
    const read = readIn(locale);
    for (const kind of ['safety', 'maintenance', 'quality']) {
      assert.deepEqual(textOf(read, kind, locale).filter((s) => /(\.\.\.|…)$/.test(s)), [], `${kind} ${locale}`);
    }
  }
});

test('the specifications do not speak of the records of the file', () => {
  for (const locale of ['es', 'gl', 'en']) assert.ok(!textOf(bare, 'specifications', locale).some((s) => s.includes('~')), locale);
});

const LONG = 'Inspeccion visual de toda la estructura y de sus apoyos';
const zip = await readZip(await writeXlsxWorkbook([{ name: 'Plan', headers: ['Cod.', 'Operaciones'], colWidths: [10, 10, 10], rows: [['A', LONG, 5], ['B', 'corta', 5], ['C', LONG], ['D', { value: LONG, style: 'default' }, 5], ['E', { value: LONG, style: 'muted' }, 5]] }]));
const sheet = new TextDecoder().decode(zip.get('xl/worksheets/sheet1.xml'));
const styles = new TextDecoder().decode(zip.get('xl/styles.xml'));
const wraps = (ref) => {
  const style = Number(new RegExp(`<c r="${ref}"(?: s="(\\d+)")?`).exec(sheet)[1] ?? 0);
  const all = styles.slice(styles.indexOf('<cellXfs')).match(/<xf [^>]*?(?:\/>|>.*?<\/xf>)/g);
  return /wrapText="1"/.test(all[style]);
};

test('in a sheet a long text is in several lines, unless it has room beside it', () => {
  assert.ok(wraps('B2') && wraps('B5'), 'the next cell would cut it');
  assert.ok(!wraps('B3') && !wraps('B4') && !wraps('B6'));
});

test('the heading of a column is whole', () => {
  const widths = [...sheet.matchAll(/<col [^>]*width="([\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(widths[1] > 'Operaciones'.length, String(widths));
  assert.deepEqual([widths[0], widths[2]], [10, 10]);
});

console.log(`t286: ${passed} passed`);
