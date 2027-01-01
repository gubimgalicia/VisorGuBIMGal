// What the review of the third round found: ~L, ~Q, ~J and ~W as the standard has them, and measuring on plans.
// Run: node --experimental-strip-types test/t271-round-three-review-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { specsForConcept } = await import('../src/domain/cost/bc3Specs.ts');

const { parsePdfPlan } = await import('../src/domain/cost/pdfPlanReader.ts');
const { keepPlanOf, pdfRatioScale, planMeasurementTotal, planMeasurementToLine } = await import('../src/domain/cost/planMeasure.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const specs = (...records) => {
  const text = ['~V|x|FIEBDC-3/2020|p||UTF-8||2|', '~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|', '~C|R##||Obra|0|', '~D|R##|P\\1\\1\\|', '~C|P|m2|p|10|', ...records].join('\r\n');
  const { budget } = readBudget(new TextEncoder().encode(text)).value;
  return specsForConcept(budget, 'P').map((c) => [c.sectionTitle, c.text]);
};
const SECTIONS = '~L||EJE\\Ejecución\\NOR\\Normas\\|';

await test('a paragraph has the section and the territory that ~Q gives it', () => {
  assert.deepEqual(
    specs(SECTIONS, '~W|*\\Todo\\GAL\\Galicia\\|', '~Q|P\\|EJE\\1\\*;\\NOR\\2\\GAL;\\|', '~J|1|Se cura\r\n7 días.|', '~J|2|Norma gallega.||n.rtf|', '~J|EJE|Otro que se llama como la sección.|'),
    [['Ejecución', 'Se cura\r\n7 días.'], ['Normas (Galicia)', 'Norma gallega.']]
  );
});
await test('the last ~Q of a concept is the one that counts, and a file may leave the territory out', () => {
  assert.deepEqual(specs('~Q|P\\|EJE\\2\\\\|', '~Q|P\\|EJE\\1\\NOR\\2\\|', '~J|1|Uno.|', '~J|2|Dos.|', SECTIONS), [['Ejecución', 'Uno.'], ['Normas', 'Dos.']]);
});
await test('the name of a file is not a text', () => {
  assert.deepEqual(specs(SECTIONS, '~L|P||EJE\\pliego.rtf\\|'), []);
  assert.deepEqual(specs(SECTIONS, '~L|P|EJE\\Con cuidado.\\|EJE\\pliego.rtf\\|'), [['Ejecución', 'Con cuidado.']]);
});
const pdf = async (...objects) => (await parsePdfPlan(new TextEncoder().encode(['%PDF-1.7', ...objects, '%%EOF'].join('\n')))).pages;
const stream = (id, dict, body) => `${id} 0 obj\n<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj`;
const PAGE = '3 0 obj\n<< /Type /Page /MediaBox [0 0 600 800] /Contents [4 0 R 5 0 R] /Resources << /XObject << /F1 6 0 R >> >> >>\nendobj';
const lengths = (page) => page.entities.map((e) => Math.round(e.length * 1000) / 1000);

await test('the scale of one stream of a page holds for the next one', async () => {
  const [page] = await pdf(PAGE, stream(4, '', '0.1 0 0 0.1 0 0 cm'), stream(5, '', '0 0 m 1000 0 l S'));
  assert.deepEqual(lengths(page), [100]);
});
await test('a form has a scale of its own, and only the last path of `s` is closed', async () => {
  const [page] = await pdf(PAGE, stream(4, '', '/F1 Do'), stream(5, '', '0 0 m 100 0 l 100 50 l 0 0 m 30 0 l 30 40 l s'), stream(6, '/Subtype /Form /Matrix [0.5 0 0 0.5 0 0]', '0 0 m 100 0 l S'));
  assert.deepEqual(lengths(page), [50, 150, 120]);
});
await test('the curves of two points are curves', async () => {
  // A quarter of a circle has 157.08. With `y` and `v` it is a little less round, and never its chord (141.42).
  const [page] = await pdf(PAGE, stream(4, '', '100 0 m 100 100 0 100 y S'), stream(5, '', '100 0 m 100 100 0 100 v S'));
  for (const length of lengths(page)) assert.ok(length > 145 && length < 200, String(length));
});
await test('the pixels of an image are not lines', async () => {
  const [page] = await pdf(PAGE, stream(4, '', 'BI /W 1 /H 1 ID 0 0 m 9 9 l S EI'), stream(5, '', '0 0 m 7 0 l S'));
  assert.deepEqual(lengths(page), [7]);
});
await test('pages in objects of a compressed file, in their order, with the size of the node above and their unit', async () => {
  const inside = ['<< /Type /Pages /Kids [8 0 R 7 0 R] /MediaBox [0 0 300 200] >>', '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>', '<< /Type /Page /Parent 2 0 R /UserUnit 2 /Contents 5 0 R >>'];
  let at = 0;
  const heads = [2, 7, 8].map((id, i) => { const head = `${id} ${at}`; at += inside[i].length + 1; return head; }).join(' ') + '\n';
  const pages = await pdf(stream(1, `/Type /ObjStm /N 3 /First ${heads.length}`, heads + inside.join('\n')), stream(4, '', '0 0 m 10 0 l S'), stream(5, '', '0 0 m 20 0 l S'));
  assert.deepEqual(pages.map((p) => [p.widthPt, ...lengths(p)]), [[600, 40], [300, 10]]);
});
await test('what is measured keeps the scale of its plan when another one is opened', () => {
  const decimals = { units: 2, dimensions: 2 };
  const wall = { id: 'm', kind: 'length', label: 'Muro', targetItemId: 'x', points: [{ x: 0, y: 0 }, { x: 72 / 0.0254, y: 0 }], sign: 1, multiplier: 1 };
  const [kept] = keepPlanOf(keepPlanOf([wall], pdfRatioScale(100), 'A.pdf'), pdfRatioScale(50), 'B.pdf');
  assert.equal(Math.round(planMeasurementTotal(kept, pdfRatioScale(50))), 100);
  const line = planMeasurementToLine(kept, pdfRatioScale(50), decimals, 'B.pdf');
  assert.deepEqual([line.comment, line.dims[1]], ['[A.pdf] Muro', 100]);
});
console.log(`t271: ${passed} passed`);
