// G3: Printable Gantt SVG pages and end-to-end conversion through svgToPdf.ts.
// Run: node --experimental-strip-types test/t197-gantt-print-test.mjs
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

const { ganttToSvgPages } = await import('../src/domain/schedule4d/ganttPrint.ts');
const { makeBaseline } = await import('../src/domain/schedule4d/tracking.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { checkPdfScaleFit, inspectPdf, printableAreaMm, svgToPdf } = await import(
  '../src/ui/viewer/svgToPdf.ts'
);

const ALLOWED_TAGS = new Set(['svg', 'g', 'path', 'line', 'polyline', 'polygon', 'circle', 'text', 'tspan']);

function assertValidSvgForPdf(svg, paper) {
  // Printable area in viewBox must match printableAreaMm(paper) exactly.
  const expected = printableAreaMm(paper);
  const vb = /viewBox="0 0 ([0-9.]+) ([0-9.]+)"/.exec(svg);
  assert.ok(vb, 'SVG must declare viewBox="0 0 W H"');
  assert.equal(Number(vb[1]), expected.widthMm);
  assert.equal(Number(vb[2]), expected.heightMm);

  // Only whitelisted SVG tags (never <rect>).
  const tags = [...svg.matchAll(/<([a-zA-Z][\w:-]*)\b/g)].map((m) => m[1].toLowerCase());
  assert.ok(tags.length > 0);
  for (const tag of tags) {
    assert.ok(ALLOWED_TAGS.has(tag), `Disallowed SVG tag <${tag}> for svgToPdf.ts`);
  }
  assert.ok(!tags.includes('rect'), 'must never emit <rect>');

  // Fits 1:1 mm at scale=100, metresPerUnit=0.1 and produces a structurally valid PDF.
  const fit = checkPdfScaleFit(svg, 100, paper, 0.1);
  assert.equal(fit.fits, true, JSON.stringify(fit));
  const pdfBytes = svgToPdf(svg, { scale: 100, metresPerUnit: 0.1, paper, title: 'Test', footerLabel: paper });
  const info = inspectPdf(pdfBytes);
  assert.equal(info.hasPdfHeader, true);
  assert.equal(info.hasXref, true);
  assert.equal(info.xrefValid, true);
  assert.equal(info.hasEof, true);
  assert.ok(info.contentStream.length > 100);
  return info;
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const step = (id, days, extra = {}) => ({
  id,
  name: id,
  phase: 'Fase 1',
  kind: 'construct',
  duration_days: days,
  start_date: '2026-01-05',
  end_date: '2026-01-05',
  depends_on: [],
  lag_days: 0,
  ifc_guids: [],
  ...extra
});

const fs = (pred_id) => ({ pred_id, type: 'FS', lag_days: 0 });

await test('empty schedule renders one valid SVG/PDF page on both A4 and A3', () => {
  const empty = { version: '1.0', project_name: 'Empty & <Plan>', start_date: '2026-01-05', steps: [] };
  for (const paper of ['A4', 'A3']) {
    const pages = ganttToSvgPages(empty, { paper, locale: 'en' });
    assert.equal(pages.length, 1);
    assert.match(pages[0], /Empty &amp; &lt;Plan&gt;/, 'XML entities must be escaped');
    assert.match(pages[0], /No tasks fall within this date range/);
    assertValidSvgForPdf(pages[0], paper);
  }
});

await test('renders critical hatching, progress, milestones, baseline, status date and working calendar holidays', () => {
  const workCal = { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] };
  const initial = resolveScheduleDates({
    version: '1.0',
    project_name: 'Viaducto "Norte" & Sur',
    start_date: '2026-01-05',
    calendar: workCal,
    steps: [
      step('A', 5, { name: 'Cimentación <A&B>', phase: 'Obra / Pila 1' }),
      step('B', 4, { name: 'Alzado', phase: 'Obra / Pila 1', links: [fs('A')] }),
      step('C', 2, { name: 'Accesos', phase: 'Obra / Pila 2' }),
      step('M', 0, { name: 'Entrega', phase: 'Obra / Pila 1', links: [fs('B')] })
    ]
  }).schedule;

  const baseline = makeBaseline(initial, '2026-01-02');
  const tracked = {
    ...initial,
    baseline,
    status_date: '2026-01-09',
    steps: initial.steps.map((s) =>
      s.id === 'A' ? { ...s, actual_start: '2026-01-07', percent_complete: 40 } : s
    )
  };

  const pages = ganttToSvgPages(tracked, {
    paper: 'A4',
    title: 'Plan de Obra <Rev. 2>',
    locale: 'es',
    showCritical: true,
    showBaseline: true
  });
  assert.equal(pages.length, 1);
  const svg = pages[0];
  assertValidSvgForPdf(svg, 'A4');

  // Escaping
  assert.match(svg, /Plan de Obra &lt;Rev\. 2&gt;/);
  assert.match(svg, /Cimentación &lt;A&amp;B&gt;/);
  // Critical hatching (<path d="M ... L ..."/>), progress inset bar, dashed baseline polygon, milestone circle, status line.
  assert.match(svg, /<path d="M /, 'critical bars and/or summary brackets emit paths');
  assert.match(svg, /stroke-dasharray="1\.4 0\.9"/, 'baseline uses dashed stroke pattern');
  assert.match(svg, /<circle /, 'critical milestone has distinct inner dot');
  assert.match(svg, /stroke-dasharray="1\.8 1\.0"/, 'status date vertical dashed line');
  assert.match(svg, /Pág\. 1\/1/);
});

await test('paginates many tasks across multiple pages repeating header and scale on each page', () => {
  const steps = Array.from({ length: 60 }, (_, i) =>
    step(`T${i + 1}`, 3, {
      name: `Actividad ${i + 1}`,
      phase: `Bloque ${Math.floor(i / 10) + 1}`,
      ...(i > 0 ? { links: [fs(`T${i}`)] } : {})
    })
  );
  const schedule = { version: '1.0', project_name: 'Multi-Page', start_date: '2026-01-05', steps };
  const pagesA4 = ganttToSvgPages(schedule, { paper: 'A4', locale: 'gl', showCritical: true });
  assert.ok(pagesA4.length >= 3, `expected >= 3 A4 pages, got ${pagesA4.length}`);

  pagesA4.forEach((svg, idx) => {
    assertValidSvgForPdf(svg, 'A4');
    assert.match(svg, new RegExp(`Páx\\. ${idx + 1}/${pagesA4.length}`));
    assert.match(svg, /Tarefa/, 'repeated table header in Galician');
  });

  const pagesA3 = ganttToSvgPages(schedule, { paper: 'A3', locale: 'en' });
  assert.ok(pagesA3.length < pagesA4.length, 'A3 fits more rows per page than A4');
  for (const svg of pagesA3) assertValidSvgForPdf(svg, 'A3');
});

await test('look-ahead interval (from/to) filters overlapping tasks and handles dependency cycles safely', () => {
  const schedule = {
    version: '1.0',
    project_name: 'Lookahead',
    start_date: '2026-01-05',
    steps: [
      step('EARLY', 5, { name: 'EarlyTask', start_date: '2026-01-05' }),
      step('MID', 5, { name: 'MidTask', start_date: '2026-01-20' }),
      step('LATE', 5, { name: 'LateTask', start_date: '2026-03-01' }),
      step('CYC1', 3, { name: 'Cycle1', start_date: '2026-01-21', links: [fs('CYC2')] }),
      step('CYC2', 3, { name: 'Cycle2', start_date: '2026-01-22', links: [fs('CYC1')] })
    ]
  };
  const pages = ganttToSvgPages(schedule, {
    paper: 'A4',
    locale: 'en',
    from: '2026-01-18',
    to: '2026-01-28'
  });
  assert.equal(pages.length, 1);
  assertValidSvgForPdf(pages[0], 'A4');
  assert.match(pages[0], /MidTask/);
  assert.match(pages[0], /Cycle1/);
  assert.doesNotMatch(pages[0], /EarlyTask/);
  assert.doesNotMatch(pages[0], /LateTask/);
});

console.log(`t197-gantt-print-test: ${passed} passed`);
