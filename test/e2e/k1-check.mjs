// Browser check for K1 (docs/14): «Ignorar penetraciones menores de XX mm» in the clash panel,
// through the real UI on one backend.
//
// Model (generated here, IFC4, site at (1000, 2000, 0)): a slab box 30 x 4 x 1 m (top at z = 1) and
// four 0.2 x 0.2 x 0.5 m beam boxes at x = 5, 10, 15, 20 whose bottoms sit 3, 15 and 40 mm into
// the slab and 30 mm above it. Box against box, the kernel's penetration is the smallest side of the
// intersection box (docs/11), so the hard clashes are exactly 3, 15 and 40 mm deep, and x = 20 is a
// soft clash (gap 30 mm) at a 50 mm clearance. The LandXML axis runs along +X from station 100 at
// x = 1000, so the clashes sit at PK 0+105, 0+110, 0+115 and 0+120.
// Checks:
//   K1a threshold 0: 4 clashes (3 hard, 1 soft), no notice, 4 BCF buttons, the ZIP holds 4 sections.
//   K1b threshold 10 typed after the run: the detection is not run again; the 3 mm clash leaves the
//       list and the counts (3 = 2 hard + 1 soft), the notice says 1 hidden, every kept card is at or
//       above 10 mm by its own label, and the ZIP and summary.csv lose PK 0+105 only.
//   K1c «Ver» lists the hidden clash (3 mm, no BCF or preview button); clicking it still isolates it.
//   K1d threshold 50: every hard clash is hidden, the soft one stays; «Duros» shows the all-hidden
//       message; threshold 0 brings all 4 back.
//   K1e running the detection again keeps the threshold.
//   K1f no console errors.
// Usage: node k1-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const b = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const c of [`${b}.ts`, path.join(b, 'index.ts')]) {
          if (existsSync(c)) return nextResolve(pathToFileURL(c).href, context);
        }
      }
      throw err;
    }
  }
});

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { readZip } = await import(pathToFileURL(path.join(REPO, 'src/domain/archive/zipArchive.ts')).href);

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outRoot = './out'] = process.argv.slice(2);
const outDir = path.resolve(outRoot, `k1-${mode}`);
rmSync(outDir, { recursive: true, force: true });
const dl = path.join(outDir, 'downloads');
mkdirSync(dl, { recursive: true });

// ---------------------------------------------------------------------------------------------
// Test model
function buildModel() {
  let id = 0;
  const L = [];
  const e = (s) => {
    id++;
    L.push(`#${id}=${s};`);
    return id;
  };
  let g = 0;
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
  const guid = () => {
    g++;
    let s = '1K1thr';
    let n = g;
    for (let i = 0; i < 16; i++) {
      s += chars[n % 64];
      n = Math.floor(n / 64);
    }
    return s;
  };
  const pt = (x, y, z) => e(`IFCCARTESIANPOINT((${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}))`);
  const ax = (p) => e(`IFCAXIS2PLACEMENT3D(#${p},$,$)`);
  const lp = (rel, a) => e(`IFCLOCALPLACEMENT(${rel ? '#' + rel : '$'},#${a})`);
  const up = e('IFCDIRECTION((0.,0.,1.))');

  const ua = e(`IFCUNITASSIGNMENT((#${e('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)')},#${e('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)')}))`);
  const ctx = e(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${ax(pt(0, 0, 0))},$)`);
  const body = e(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#${ctx},$,.MODEL_VIEW.,$)`);
  const project = e(`IFCPROJECT('${guid()}',$,'K1 E2E',$,$,$,$,(#${ctx}),#${ua})`);
  const sitePl = lp(null, ax(pt(1000, 2000, 0)));
  const site = e(`IFCSITE('${guid()}',$,'Site',$,$,#${sitePl},$,$,.ELEMENT.,$,$,$,$,$)`);
  const bldPl = lp(sitePl, ax(pt(0, 0, 0)));
  const bld = e(`IFCBUILDING('${guid()}',$,'Bridge',$,$,#${bldPl},$,$,.ELEMENT.,$,$,$)`);
  const stPl = lp(bldPl, ax(pt(0, 0, 0)));
  const storey = e(`IFCBUILDINGSTOREY('${guid()}',$,'Deck',$,$,#${stPl},$,$,.ELEMENT.,0.)`);
  e(`IFCRELAGGREGATES('${guid()}',$,$,$,#${project},(#${site}))`);
  e(`IFCRELAGGREGATES('${guid()}',$,$,$,#${site},(#${bld}))`);
  e(`IFCRELAGGREGATES('${guid()}',$,$,$,#${bld},(#${storey}))`);
  /** A box: rectangle w x d centred on (cx, cy) in the placement, extruded h up. */
  const box = (cx, cy, w, d, h) => {
    const prof = e(`IFCRECTANGLEPROFILEDEF(.AREA.,$,#${e(`IFCAXIS2PLACEMENT2D(#${e(`IFCCARTESIANPOINT((${cx.toFixed(4)},${cy.toFixed(4)}))`)},$)`)},${w.toFixed(4)},${d.toFixed(4)})`);
    const ext = e(`IFCEXTRUDEDAREASOLID(#${prof},#${ax(pt(0, 0, 0))},#${up},${h.toFixed(4)})`);
    return e(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${e(`IFCSHAPEREPRESENTATION(#${body},'Body','SweptSolid',(#${ext}))`)}))`);
  };
  const products = [];
  products.push(e(`IFCSLAB('${guid()}',$,'Deck slab',$,$,#${lp(stPl, ax(pt(0, 0, 0)))},#${box(15, 0, 30, 4, 1)},$,.FLOOR.)`));
  // Beam bottoms: 3, 15 and 40 mm into the slab, then 30 mm above it.
  const beams = [
    [5, 0.997, 'Beam x5 3mm'],
    [10, 0.985, 'Beam x10 15mm'],
    [15, 0.96, 'Beam x15 40mm'],
    [20, 1.03, 'Beam x20 gap30mm']
  ];
  for (const [x, z, name] of beams) {
    products.push(e(`IFCBEAM('${guid()}',$,'${name}',$,$,#${lp(stPl, ax(pt(x, 0, z)))},#${box(0, 0, 0.2, 0.2, 0.5)},$,.BEAM.)`));
  }
  e(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid()}',$,$,$,(${products.map((p) => '#' + p).join(',')}),#${storey})`);
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
    "FILE_NAME('k1_threshold.ifc','2026-11-28T00:00:00',(''),(''),'gen','gen','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    ...L,
    'ENDSEC;',
    'END-ISO-10303-21;',
    ''
  ].join('\r\n');
}

const LANDXML = `<?xml version="1.0" encoding="UTF-8"?>
<LandXML version="1.2">
  <Units><Metric linearUnit="meter" angularUnit="grads" directionUnit="grads"/></Units>
  <Alignments>
    <Alignment name="EJE_K1" staStart="100.0">
      <CoordGeom>
        <Line length="30.0"><Start>2000.0 1000.0</Start><End>2000.0 1030.0</End></Line>
      </CoordGeom>
    </Alignment>
  </Alignments>
</LandXML>
`;

const ifcPath = path.join(outDir, 'k1_threshold.ifc');
const xmlPath = path.join(outDir, 'k1_axis.xml');
writeFileSync(ifcPath, buildModel());
writeFileSync(xmlPath, LANDXML);

// ---------------------------------------------------------------------------------------------
const results = [];
const check = (id, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9400 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const profileDir = path.resolve(outRoot, `profile-k1-${mode}`);
const { proc, wsUrl } = await launch({ port, profileDir });
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) =>
  errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text)
);
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);
try {
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
} catch {
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
}

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
    await sleep(150);
  }
  throw new Error('timeout ' + expr);
}
const setSelect = (selector, value) =>
  ev(
    `(() => { const s = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`
  );
const setInput = (selector, value) =>
  ev(
    `(() => { const s = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`
  );
async function setFile(selector, file) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error('no input ' + selector);
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [path.resolve(file)] });
}
const clickText = (text) =>
  ev(
    `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) return false; b.click(); return true; })()`
  );
const frames = () =>
  ev(`new Promise((r) => { let i = 0; const f = () => (++i >= 4 ? r(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`);
async function shot(name) {
  await frames();
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
}
async function waitDownload(pred, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const f = readdirSync(dl).find((n) => pred(n) && !n.endsWith('.crdownload'));
    if (f) {
      await sleep(300);
      return path.join(dl, f);
    }
    await sleep(200);
  }
  throw new Error('download timeout');
}
/** Everything the panel shows about the result, read from the DOM. */
const panelState = () =>
  ev(`(() => {
    const q = (s) => document.querySelector(s);
    const card = (c) => {
      const metric = c.querySelector('.clash-metric')?.textContent ?? '';
      const m = metric.match(/([\\d.,]+)\\s*mm/);
      return {
        kind: c.dataset.clashKind,
        mm: m ? Number(m[1].replace(/\\./g, '').replace(',', '.')) : null,
        bcf: !!c.querySelector('.clash-bcf-btn'),
        preview: [...c.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Ver SVG' || b.title.includes('SVG'))
      };
    };
    const main = [...document.querySelectorAll('.clash-results > .clash-list:not(.clash-ignored-list) > .clash-card')].map(card);
    const ignored = [...document.querySelectorAll('[data-testid="clash-ignored-list"] .clash-card')].map(card);
    return {
      stats: q('.clash-summary-stats')?.textContent.trim() ?? null,
      pills: [...document.querySelectorAll('.clash-pill')].map((p) => p.textContent.trim()),
      notice: q('[data-testid="clash-threshold-notice"] span')?.textContent.trim() ?? null,
      empty: q('.clash-results > .clash-empty')?.textContent.trim() ?? null,
      main,
      ignored
    };
  })()`);
async function runClash() {
  await ev(`document.querySelector('.clash-run-btn').click(), true`);
  await waitFor(`!document.querySelector('.clash-run-btn').disabled && !!document.querySelector('.clash-results')`);
  await sleep(300);
}
async function setThreshold(mm) {
  await setInput('[data-testid="clash-ignore-below"]', String(mm));
  await frames();
}
async function exportZip(tag) {
  for (const f of readdirSync(dl)) rmSync(path.join(dl, f), { force: true });
  await clickText('Exportar ZIP DXF');
  const zipPath = await waitDownload((n) => n.endsWith('.zip'), 60000);
  const zip = await readZip(new Uint8Array(readFileSync(zipPath)));
  const names = [...zip.keys()];
  const csv = new TextDecoder().decode(zip.get('summary.csv'));
  writeFileSync(path.join(outDir, `summary-${tag}.csv`), csv);
  const rows = csv.trim().split(/\r?\n/).slice(1);
  return {
    sections: names.filter((n) => n.startsWith('individual/') && n.endsWith('.dxf')).map((n) => n.match(/0\+\d{3}/)?.[0]).sort(),
    // pk_label carries decimals (0+105.00); the file names carry the whole metre (0+105).
    csvPks: rows.map((r) => r.split(',')[3].match(/0\+\d{3}/)?.[0]).sort(),
    hasMaster: names.includes('clashes_all.dxf')
  };
}

try {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && !!window.__gubim_kernel__ && !!document.querySelector('input[type=file][accept=".ifc"]')`);
  await setFile('input[type=file][accept=".ifc"]', ifcPath);
  await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 1`);
  await sleep(500);

  // Count detection runs: the panel calls this same kernel object.
  await ev(`(() => {
    const k = window.__gubim_kernel__;
    const orig = k.detectClashes.bind(k);
    window.__k1_runs__ = 0;
    k.detectClashes = (...a) => { window.__k1_runs__++; return orig(...a); };
    return true;
  })()`);

  await ev(`document.querySelector('.tab-clash').click(), true`);
  await waitFor(`[...document.querySelector('.clash-class-a').options].some((o) => o.value === 'IfcBeam')`);
  await setSelect('.clash-class-a', 'IfcBeam');
  await setSelect('.clash-class-b', 'IfcSlab');
  await setInput('.clash-clearance-input', '50');
  await runClash();
  await setFile('input[type=file][accept=".xml,.landxml"]', xmlPath);
  await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Exportar ZIP DXF')`, 15000);

  // K1a: no threshold.
  const s0 = await panelState();
  const zip0 = await exportZip('t0');
  const hardMm0 = s0.main.filter((c) => c.kind === 'hard').map((c) => c.mm);
  check(
    'K1a threshold 0: 3 hard (40/15/3 mm) + 1 soft, no notice, 4 BCF buttons, ZIP with 4 sections',
    s0.main.length === 4 &&
      JSON.stringify(hardMm0) === JSON.stringify([40, 15, 3]) &&
      s0.main.filter((c) => c.kind === 'soft').length === 1 &&
      s0.notice === null &&
      s0.main.every((c) => c.bcf) &&
      JSON.stringify(zip0.sections) === JSON.stringify(['0+105', '0+110', '0+115', '0+120']) &&
      JSON.stringify(zip0.csvPks) === JSON.stringify(zip0.sections) &&
      zip0.hasMaster,
    { s0, zip0 }
  );
  await shot('01-threshold-0');

  // K1b: 10 mm, typed after the run.
  await setThreshold(10);
  const runsAfterTyping = await ev('window.__k1_runs__');
  const s10 = await panelState();
  const zip10 = await exportZip('t10');
  check(
    'K1b threshold 10: no new detection, 3 mm clash out of list/counts/ZIP/CSV, notice says 1 hidden',
    runsAfterTyping === 1 &&
      s10.main.length === 3 &&
      s10.main.every((c) => c.kind === 'soft' || c.mm >= 10) &&
      s10.stats?.startsWith('3 choques') &&
      JSON.stringify(s10.pills) === JSON.stringify(['Todos (3)', 'Duros (2)', 'Blandos (1)']) &&
      s10.notice === '1 choque oculto por el umbral de 10 mm' &&
      s10.ignored.length === 0 &&
      s10.main.every((c) => c.bcf) &&
      JSON.stringify(zip10.sections) === JSON.stringify(['0+110', '0+115', '0+120']) &&
      JSON.stringify(zip10.csvPks) === JSON.stringify(zip10.sections),
    { runsAfterTyping, s10, zip10 }
  );

  // K1c: show the hidden ones.
  await ev(`document.querySelector('[data-testid="clash-threshold-toggle"]').click(), true`);
  await frames();
  const sShown = await panelState();
  await ev(`document.querySelector('[data-testid="clash-ignored-list"] .clash-card').click(), true`);
  await sleep(400);
  const isolated = await ev(
    `[...document.querySelectorAll('[data-testid="clash-ignored-list"] .clash-card')].map((c) => c.classList.contains('active'))`
  );
  await ev(`document.querySelector('[data-testid="clash-ignored-list"]').scrollIntoView({ block: 'end' }), true`);
  await shot('02-threshold-10-hidden-shown');
  check(
    'K1c «Ver» lists the 3 mm clash without BCF/preview buttons; clicking it selects it; main list unchanged',
    sShown.ignored.length === 1 &&
      sShown.ignored[0].mm === 3 &&
      !sShown.ignored[0].bcf &&
      !sShown.ignored[0].preview &&
      JSON.stringify(isolated) === JSON.stringify([true]) &&
      sShown.main.length === 3 &&
      (await ev(`document.querySelector('[data-testid="clash-threshold-toggle"]').textContent.trim()`)) === 'Ocultar',
    { sShown, isolated }
  );

  // K1d: 50 mm hides every hard clash; the soft one stays.
  await setThreshold(50);
  const s50 = await panelState();
  await ev(`[...document.querySelectorAll('.clash-pill')][1].click(), true`);
  await frames();
  const s50hard = await panelState();
  await shot('03-threshold-50-hard-filter');
  await ev(`[...document.querySelectorAll('.clash-pill')][0].click(), true`);
  await setThreshold(0);
  const sBack = await panelState();
  check(
    'K1d threshold 50: only the soft clash kept, 3 hidden, «Duros» shows the all-hidden message; 0 restores 4',
    s50.main.length === 1 &&
      s50.main[0].kind === 'soft' &&
      s50.notice === '3 choques ocultos por el umbral de 50 mm' &&
      s50.ignored.length === 3 &&
      s50hard.main.length === 0 &&
      s50hard.empty === 'Todos los choques de este filtro están por debajo del umbral.' &&
      sBack.main.length === 4 &&
      sBack.notice === null &&
      sBack.ignored.length === 0,
    { s50, s50hard, sBack }
  );

  // K1e: the threshold survives a new detection run.
  await setThreshold(10);
  await runClash();
  const sRerun = await panelState();
  check(
    'K1e running the detection again keeps the 10 mm threshold (2 runs in total)',
    (await ev('window.__k1_runs__')) === 2 &&
      (await ev(`document.querySelector('[data-testid="clash-ignore-below"]').value`)) === '10' &&
      sRerun.main.length === 3 &&
      sRerun.notice === '1 choque oculto por el umbral de 10 mm',
    { sRerun }
  );
  check('K1f no console errors', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  console.log('FAIL exception', err.stack ?? err);
  results.push(false);
  try {
    await shot('99-error');
  } catch {}
} finally {
  cdp.close();
  try {
    proc.kill();
  } catch {}
  await sleep(500);
  try {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (err) {
    // Windows may still hold a file of a browser that is closing: it says nothing of the viewer.
    console.log(`profile left behind: ${err.message}`);
  }
}
const ok = results.length > 0 && results.every(Boolean);
console.log(`k1 ${mode}: ${results.filter(Boolean).length}/${results.length} pass`);
process.exit(ok ? 0 : 1);
