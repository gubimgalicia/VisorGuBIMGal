// What joins the planning tools to the viewer: stations of the tasks and PDFs of several sheets.
// Run: node --experimental-strip-types test/t202-planning-integration-test.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
          if (existsSync(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
      throw err;
    }
  }
});


const { parseLandXml, bindAlignmentToModel } = await import('../src/domain/alignment/landXml.ts');
const { stationsOfSteps } = await import('../src/domain/schedule4d/stepStations.ts');
const { ganttToSvgPages } = await import('../src/domain/schedule4d/ganttPrint.ts');
const { inspectPdf, svgsToPdf, svgToPdf } = await import('../src/ui/viewer/svgToPdf.ts');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

// LandXML gives northing first: 100 m to the east from (0, 0), starting at station 1000.
const alignment = parseLandXml(`<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2"><Units><Metric linearUnit="meter"/></Units>
  <Alignments><Alignment name="A" length="100" staStart="1000"><CoordGeom>
  <Line length="100"><Start>0 0</Start><End>0 100</End></Line></CoordGeom></Alignment></Alignments></LandXML>`).alignments[0];

test('the stations of a task are those of all its elements', () => {
  const boxes = new Map([
    [1, [10, 2, 0, 20, 4, 3]],
    [2, [40, -4, 0, 45, -2, 3]],
    [3, [90, 0, 0, 130, 1, 3]], // sticks out past the end
    [4, [300, 0, 0, 310, 1, 3]], // wholly past it
    [5, [-0.5, 30, 0, -0.2, 31, 3]] // half a metre before the start
  ]);
  const matches = { a: { m: [1, 2] }, b: { m: [3] }, c: { m: [4] }, d: { m: [5, 99] }, e: { gone: [1] }, f: {} };
  const bound = bindAlignmentToModel(alignment);
  let reads = 0;
  const cache = new Map();
  const run = () =>
    stationsOfSteps(
      matches,
      (id) => (id === 'm' ? bound : undefined),
      () => ({ get: (id) => (reads++, boxes.get(id)) }),
      () => cache
    );
  const near = (span, from, to) => assert.ok(Math.abs(span.from - from) < 1e-6 && Math.abs(span.to - to) < 1e-6, JSON.stringify(span));
  const s = run();
  near(s.a, 1010, 1045);
  near(s.b, 1090, 1090);
  near(s.d, 1000, 1000);
  assert.deepEqual(Object.keys(s).sort(), ['a', 'b', 'd']);
  const before = reads;
  assert.deepEqual(run(), s);
  assert.equal(reads, before, 'the second time comes from the cache');
});

const step = (id, phase, start, end) => ({
  id, name: `Tarea ${id}`, phase, kind: 'construct', duration_days: 5, start_date: start, end_date: end, depends_on: [], lag_days: 0, ifc_guids: []
});
const options = { scale: 100, metresPerUnit: 0.1, paper: 'A4', title: 'x' };

test('a long schedule becomes one PDF with all its sheets and a valid object table', () => {
  const steps = Array.from({ length: 120 }, (_, i) => step(`T${i}`, `F${i % 3}`, '2026-01-05', '2026-01-10'));
  const pages = ganttToSvgPages({ version: '1', project_name: 'x', start_date: '2026-01-05', steps }, { paper: 'A4', locale: 'es' });
  assert.ok(pages.length >= 4);
  const pdf = svgsToPdf(pages, options);
  const info = inspectPdf(pdf);
  assert.ok(info.hasPdfHeader && info.hasEof && info.xrefValid);
  assert.equal(info.objectCount, 3 + 2 * pages.length);
  const text = new TextDecoder('latin1').decode(pdf);
  assert.equal(text.match(/\/Type \/Page /g).length, pages.length);
  assert.ok(text.includes(`/Count ${pages.length} `));
  for (const [, id] of text.matchAll(/\/Contents (\d+) 0 R/g)) assert.ok(text.includes(`\n${id} 0 obj\n<< /Length`), id);
  assert.deepEqual(svgsToPdf([pages[0]], options), svgToPdf(pages[0], options));
});

test('printing a period keeps the outline numbers of the plan', () => {
  const steps = [step('A', 'P', '2026-01-05', '2026-01-10'), step('B', 'P', '2026-03-02', '2026-03-07'), step('C', 'Q', '2026-03-02', '2026-03-07')];
  const [page] = ganttToSvgPages({ version: '1', project_name: 'x', start_date: '2026-01-05', steps }, { paper: 'A3', locale: 'es', from: '2026-03-01', to: '2026-03-31' });
  assert.ok(page.includes('1.2 Tarea B') && page.includes('2.1 Tarea C') && !page.includes('Tarea A'));
});

test('long names in capitals stop before the dates, and a last milestone stays inside the frame', () => {
  const name = 'Ó'.repeat(90);
  const steps = [{ ...step('A', 'P', '2026-01-05', '2026-01-10'), name }, { ...step('M', 'P', '2026-02-02', '2026-02-02'), duration_days: 0 }];
  for (const [paper, column, right] of [['A4', 54, 275.5], ['A3', 76, 398.5]]) {
    const [page] = ganttToSvgPages({ version: '1', project_name: 'x', start_date: '2026-01-05', steps }, { paper, locale: 'es' });
    const [, x, size, text] = /<text x="([\d.]+)" y="[\d.]+" font-size="([\d.]+)"[^>]*>(1\.1 Ó[^<]*)/.exec(page);
    assert.ok(text.endsWith('…') && text.length > 20, text);
    // In Helvetica `Ó` is 0.778 em wide, `1.1 ` 1.668 em and the ellipsis 1 em.
    const width = (1.668 + 0.778 * (text.length - 5) + 1) * Number(size);
    assert.ok(Number(x) + width < column, `${paper}: ${text}`);
    const corners = [...page.matchAll(/<polygon points="([\d., ]+)"[^>]*stroke-width="0\.(?:32|5)"/g)].map((m) => m[1].split(' ').map((p) => Number(p.split(',')[0])));
    assert.ok(corners.length > 0 && corners.flat().every((cx) => cx <= right), `${paper}: ${JSON.stringify(corners)}`);
  }
});

console.log(`t202-planning-integration-test: ${passed} passed`);
