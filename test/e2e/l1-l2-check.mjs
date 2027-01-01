// Browser E2E check for L1 + L2: standalone LandXML alignment importer (topbar + shared store),
// Models & Alignments list, 3D axis overlay, GIS polyline, ClashPanel sharing,
// 3D cross-section cut at PK, Plan with PK labels, Longitudinal Profile sheet, and the batch ZIP
// of cross-sections with their combined DXF.
// Usage: node l1-l2-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL = path.resolve(REPO, 'public/samples/SimpleWall.ifc');

// Alignment running along SimpleWall's length (X = -2..+2, Y = 0) with a vertical parabolic profile
const LANDXML = `<?xml version="1.0" encoding="UTF-8"?>
<LandXML version="1.2">
  <Units><Metric linearUnit="meter" angularUnit="grads" directionUnit="grads" /></Units>
  <Alignments>
    <Alignment name="EJE_L1_L2" staStart="100.0" length="20.0">
      <CoordGeom>
        <Line length="20.0">
          <Start>0.0 -10.0</Start>
          <End>0.0 10.0</End>
        </Line>
      </CoordGeom>
      <Profile name="Rasante_Test">
        <ProfAlign name="Rasante_L2">
          <PVI>100.0 1.0</PVI>
          <ParaCurve length="6.0">110.0 2.5</ParaCurve>
          <PVI>120.0 2.0</PVI>
        </ProfAlign>
      </Profile>
    </Alignment>
  </Alignments>
</LandXML>`;
const xmlPath = path.join(outDir, `l1-l2-axis-${mode}.xml`);
writeFileSync(xmlPath, LANDXML, 'utf8');
const otherPath = path.join(outDir, `l1-l2-other-${mode}.xml`);
writeFileSync(
  otherPath,
  LANDXML.replace('EJE_L1_L2', 'EJE_OTRO').replace(/staStart="[^"]*"/, 'staStart="500"'),
  'utf8'
);

const downloads = path.resolve(outDir, `downloads-l1l2-${mode}`);
rmSync(downloads, { recursive: true, force: true });
mkdirSync(downloads, { recursive: true });

/** The files of a ZIP, stored or deflated, read from its central directory. */
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  const files = new Map();
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const skip = nameLen + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const name = bytes.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const local = view.getUint32(at + 42, true);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(data) : data);
    at += 46 + skip;
  }
  return files;
}

/** LINE entities per layer. */
function linesByLayer(dxf) {
  const counts = new Map();
  for (const m of dxf.matchAll(/0\r\nLINE\r\n8\r\n([^\r]*)\r\n/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  return counts;
}

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9410 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-l1l2-${mode}`)
});
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) => {
  errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
});
cdp.on('Log.entryAdded', (p) => {
  const e = p.entry;
  if (e.level !== 'error' && e.level !== 'warning') return;
  let local = true;
  try {
    const h = new URL(e.url ?? '').hostname;
    local = !h || h === '127.0.0.1' || h === 'localhost';
  } catch {}
  if (e.source === 'network' && (!local || /favicon\.ico$/.test(e.url ?? ''))) return;
  if (e.level === 'warning' && /GL Driver Message \([^,]*, Performance,/.test(e.text)) return;
  errors.push(`log ${e.level}: ${e.text.slice(0, 300)}${e.url ? ' ' + e.url : ''}`);
});
await cdp.send('Log.enable');
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 45000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
    await sleep(100);
  }
  throw new Error('timeout ' + expr);
}
const frames = (n = 3) =>
  ev(
    `new Promise((res) => { let i = 0; const f = () => (++i >= ${n} ? res(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`
  );

async function setFile(selector, filePath) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
}

const setSelect = (sel, val) =>
  ev(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(val)});
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(
    `!!window.__gubim_dev__ && !!window.__gubim_kernel__ && !!window.__gubim_dev__.activeRenderer && !!document.querySelector('[data-testid="landxml-file-input"]')`
  );

  // L1a: Load IFC + standalone LandXML from topbar; verify alignment card + vertical profile badge + 3D overlay
  await setFile('input[type=file][accept=".ifc"]', MODEL);
  await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 1`);
  await setFile('[data-testid="landxml-file-input"]', xmlPath);
  await waitFor(`document.querySelectorAll('[data-testid="alignment-card"]').length === 1`);
  await frames(4);

  const l1State = await ev(`({
    cardName: document.querySelector('[data-testid="alignment-card"]')?.getAttribute('data-alignment-name'),
    cardText: document.querySelector('[data-testid="alignment-card"]')?.textContent ?? '',
    overlayLines: document.querySelectorAll('[data-testid="alignment-3d-overlay"] line').length,
    overlayPks: document.querySelectorAll('[data-testid="alignment-3d-overlay"] .alignment-pk-pill').length
  })`);
  check(
    'L1 standalone LandXML loads into alignment list with PK range, profile badge, and 3D axis overlay',
    l1State.cardName === 'EJE_L1_L2' &&
      /0\+100/.test(l1State.cardText) &&
      /Rasante/.test(l1State.cardText) &&
      l1State.overlayLines > 0 &&
      l1State.overlayPks > 0,
    l1State
  );

  // L2a: Switch SectionDxfPanel to 'alignment' preset, cut 3D at PK 110, generate transverse section
  await ev(`document.querySelector('[data-testid="tab-dxf"]').click(); true`);
  await waitFor(`!!document.querySelector('.dxf-cut-preset')`, 5000);
  await setSelect('.dxf-cut-preset', 'alignment');
  await waitFor(`!!document.querySelector('[data-testid="align-cut-3d-btn"]')`, 5000);

  await ev(`document.querySelector('[data-testid="align-cut-3d-btn"]').click(); true`);
  await frames(3);
  const cut3d = await ev(`window.__gubim_dev__.activeRenderer?.sectionPlanes?.length ?? window.__gubim_dev__.renderer.getSectionPlanes?.().length ?? 1`);

  await ev(`document.querySelector('.dxf-generate-btn').click(); true`);
  await waitFor(`!!document.querySelector('.drawing-preview svg')`, 20000);
  const crossSvg = await ev(`document.querySelector('.drawing-preview')?.innerHTML?.length ?? 0`);
  check(
    'L2a alignment transverse cross-section cuts 3D and renders preview SVG',
    cut3d > 0 && crossSvg > 200,
    { cut3d, crossSvg }
  );

  // L2b: Plan with PK labels
  await setSelect('[data-testid="align-drawing-mode"]', 'plan-pk');
  await frames(2);
  await ev(`document.querySelector('.dxf-generate-btn').click(); true`);
  await frames(3);
  const planSvgText = await ev(`document.querySelector('.drawing-preview')?.innerHTML ?? ''`);
  check(
    'L2b alignment plan renders centerline and PK labels',
    planSvgText.includes('<polyline') && /0\+100/.test(planSvgText),
    { hasPolyline: planSvgText.includes('<polyline'), hasPk: /0\+100/.test(planSvgText) }
  );

  // L2c: Longitudinal profile sheet (<ProfAlign>)
  await setSelect('[data-testid="align-drawing-mode"]', 'profile');
  await frames(2);
  await ev(`document.querySelector('.dxf-generate-btn').click(); true`);
  await frames(3);
  const { data: shotData } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `l1l2-${mode}-profile.png`), Buffer.from(shotData, 'base64'));
  const profileSvgText = await ev(`document.querySelector('.drawing-preview')?.innerHTML ?? ''`);
  check(
    'L2c longitudinal profile sheet renders design rasante and guitar table',
    profileSvgText.includes('Perfil longitudinal') &&
      profileSvgText.includes('Rasante') &&
      profileSvgText.includes('<polyline'),
    {
      hasTitle: profileSvgText.includes('Perfil longitudinal'),
      hasRasante: profileSvgText.includes('Rasante'),
      hasCurve: profileSvgText.includes('<polyline')
    }
  );

  // L2e: batch ZIP of cross-sections every 0.04 m across the wall's 0.2 m thickness, depth 0,
  // with every section also joined in one combined DXF.
  await setSelect('[data-testid="align-drawing-mode"]', 'cross-section');
  await waitFor(`!!document.querySelector('[data-testid="align-batch-zip-btn"]')`, 5000);
  const setInput = (sel, val) =>
    ev(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(val)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
  await setInput('[data-testid="align-pk-start"]', '109.92');
  await setInput('[data-testid="align-pk-end"]', '110.08');
  await setInput('[data-testid="align-pk-step"]', '0.04');
  await setSelect('.dxf-depth-mode', 'custom');
  await waitFor(`!!document.querySelector('.dxf-depth')`, 5000);
  await setInput('.dxf-depth', '0');
  await frames(2);
  await ev(`document.querySelector('[data-testid="align-batch-zip-btn"]').click(); true`);
  let zipName;
  for (let i = 0; i < 300 && !zipName; i++) {
    await sleep(100);
    zipName = readdirSync(downloads).find((f) => /\.zip$/i.test(f));
  }
  const zip = zipName ? unzip(readFileSync(path.join(downloads, zipName))) : new Map();
  const names = [...zip.keys()];
  const combined = zip.get('secciones_all.dxf')?.toString('latin1') ?? '';
  const singles = new Map();
  for (const [name, data] of zip) {
    if (!name.startsWith('dxf/')) continue;
    for (const [layer, n] of linesByLayer(data.toString('latin1'))) singles.set(layer, (singles.get(layer) ?? 0) + n);
  }
  const joined = linesByLayer(combined);
  const sameLines = singles.size > 0 && [...singles].every(([layer, n]) => joined.get(layer) === n);
  const titles = [...combined.matchAll(/\r\n1\r\n(PK [^\r]*)\r\n/g)].map((m) => m[1]);
  const status = await ev(`document.body.innerText.includes('secciones_all.dxf')`);
  check(
    'L2e batch ZIP holds every section and the combined DXF of them all',
    names.filter((n) => n.startsWith('dxf/')).length === 5 &&
      combined.includes('GUBIM_MASTER_GRID sections=5 units=m') &&
      titles.join('|') ===
        ['109.92', '109.96', '110.00', '110.04', '110.08'].map((pk) => `PK 0+${pk} (prof. 0.000 m)`).join('|') &&
      sameLines &&
      status,
    { zipName, names: names.filter((n) => !n.startsWith('svg/')), titles, sameLines, status }
  );

  // L2f: what is typed belongs to the alignment, whatever else changes in it. Another one brings its own.
  await setInput('[data-testid="align-pk-input"]', '110.05');
  const inputs = () => ev(`['align-pk-input', 'align-pk-start', 'align-pk-end', 'align-pk-step'].map((id) => document.querySelector('[data-testid="' + id + '"]').value)`);
  const typed = await inputs();
  const alignments = (body) =>
    ev(`import('/src/ui/stores/alignmentStore.ts').then(({ alignmentStore: a }) => { const { entries } = a.getState(); ${body}; return true; })`);
  await alignments('a.toggleVisibility(entries[0].id)');
  await frames(3);
  const hidden = await inputs();
  await alignments('a.toggleVisibility(entries[0].id)');
  await frames(3);
  const shown = await inputs();
  await setFile('[data-testid="landxml-file-input"]', otherPath);
  await waitFor(`document.querySelector('[data-testid="align-pk-start"]')?.value === '500'`, 5000).catch(() => {});
  const other = await inputs();
  check(
    'L2f hiding the alignment keeps the PKs that were typed, and another alignment brings its own',
    typed.join() === '110.05,109.92,110.08,0.04' && hidden.join() === typed.join() && shown.join() === typed.join() &&
      other[1] === '500' && other[0] !== typed[0],
    { typed, hidden, shown, other }
  );
} catch (err) {
  check('HARNESS', false, String(err?.stack ?? err));
} finally {
  check('L2d no console errors', errors.length === 0, errors.slice(0, 5));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`l1l2 ${mode}: ${results.length - failed}/${results.length} pass`);
  process.exitCode = failed ? 1 : 0;
  cdp.close();
  proc.kill();
}
