// Browser check for point coordinates, their CSV and edge lines, on the two bridge models in
// test/models/bridges (gitignored, local only; without them it is SKIPPED, unless
// GUBIM_REQUIRE_MODELS=1). The kernel under Node (test/lib/bridges.mjs) says where the box
// girder's top edge runs; the app is then driven with the mouse, as a user would:
//   B1 the box girder bridge (119 MB, 5,851 elements) opens;
//   B2 the edge-line tool shows the edge under the pointer, and a click on it in the first span
//      gives the whole line through the seven girder segments, as the kernel traces it (of the
//      six such lines, the first that can be seen: the top edges lie inside the sidewalk slabs);
//   B3 the coordinate tool reads out the girder corner under the pointer before the click (X, Y,
//      Z to the millimetre, "vértice"), and the click keeps it, on screen and in the list;
//   B4 the CSV of coordinates has one row per point: the corner, then every point of the line
//      in order, each with its own segment's GlobalId and class; the downloaded file is that text;
//   B5 the precast girder bridge opens beside it;
//   B6 no console errors.
// Usage: node bridges-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { applyMode, connect, launch, sleep } from './cdp.mjs';
import { CAJON, CAJON_GIRDER, PREFAB, bridgeModelsPresent, linesThrough, openBridge } from '../lib/bridges.mjs';

const [mode, base, outDir] = process.argv.slice(2);
if (!bridgeModelsPresent('bridges-check')) process.exit(0);
mkdirSync(outDir, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

// What the app should find, from the kernel under Node.
const reference = await openBridge(CAJON);
const lines = await linesThrough(reference, CAJON_GIRDER[0], CAJON_GIRDER);
const girderBox = reference.boxes.get(CAJON_GIRDER[0]);
reference.free();
const mm = (v) => v.toFixed(3);

const { proc, wsUrl } = await launch({
  port: 9360 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9),
  profileDir: path.resolve(outDir, `profile-bridges-${mode}`)
});
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => p.type === 'error' && errors.push(p.args.map((a) => a.value ?? a.description).join(' ')));
cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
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
const downloads = path.resolve(outDir, `downloads-bridges-${mode}`);
rmSync(downloads, { recursive: true, force: true });
mkdirSync(downloads, { recursive: true });
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
    await sleep(100);
  }
  return null;
}
const frames = (n) =>
  ev(`new Promise((res) => { let i = 0; const f = () => (++i >= ${n} ? res(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`);
const R = 'window.__gubim_dev__.renderer';

async function openFile(file) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][accept=".ifc"]' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
}

async function setTool(kind) {
  await ev(`(() => {
    const s = document.querySelector('.measure-mode');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(kind)});
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return s.value;
  })()`);
}

/** Canvas pixels to page pixels. */
async function pageAt(px) {
  const r = await ev(`(() => { const b = document.querySelector('canvas.bim-viewport').getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; })()`);
  return { x: r.left + px.x, y: r.top + px.y, inside: px.x > 4 && px.y > 4 && px.x < r.width - 4 && px.y < r.height - 4 };
}
const move = (at) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' });
async function click(at) {
  await move(at);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1 });
}

/**
 * Looks at point `p` of the line from outside the girder, from above, level and below in turn
 * (the left sidewalk slab sits on the top edge, so from above it hides it), and returns where it
 * shows when the girder itself is drawn there, nothing in front of it.
 */
async function aimAt(p, next) {
  const centre = [(girderBox[0] + girderBox[3]) / 2, (girderBox[1] + girderBox[4]) / 2];
  const along = [next[0] - p[0], next[1] - p[1]];
  const len = Math.hypot(...along) || 1;
  const d = [along[0] / len, along[1] / len];
  let out = [-d[1], d[0]];
  if (out[0] * (p[0] - centre[0]) + out[1] * (p[1] - centre[1]) < 0) out = [d[1], -d[0]];
  const misses = [];
  for (const elevation of [0.45, 0.05, -0.25, -0.6]) {
    const pose = { target: p, distance: 18, azimuth: Math.atan2(out[1], out[0]), elevation, projection: 'perspective' };
    await ev(`(() => { ${R}.setCameraPose(${JSON.stringify(pose)}); return true; })()`);
    await frames(6);
    const px = await ev(`${R}.project(${JSON.stringify(p)})`);
    if (!px) {
      misses.push(`${elevation}: behind the camera`);
      continue;
    }
    const ref = await ev(`${R}.pick(${px.x}, ${px.y})`);
    if (!ref || !CAJON_GIRDER.includes(ref.expressId)) {
      misses.push(`${elevation}: picked ${ref?.expressId ?? 'nothing'}`);
      continue;
    }
    const at = await pageAt(px);
    if (at.inside) return { px, at, elevation };
    misses.push(`${elevation}: off canvas`);
  }
  return { miss: misses.join(', ') };
}

try {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && !!document.querySelector('input[type=file][accept=".ifc"]')`);

  // B1
  const t0 = Date.now();
  await openFile(CAJON);
  const ready = await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 1`, 300000);
  check('B1 the box girder bridge opens', Boolean(ready), { seconds: Math.round((Date.now() - t0) / 1000) });
  if (!ready) throw new Error('model did not open');

  await ev(`(() => { const b = document.querySelector('[data-testid="dock-measure"]'); if (!document.querySelector('.measure-mode')) b.click(); return true; })()`);
  await waitFor(`!!document.querySelector('.measure-mode')`, 5000);

  // B2: aim at a segment in the middle of the first span of each line in turn, lowest first;
  // hover it, check the highlighted edge is that segment, click it.
  await setTool('chain');
  let line = null;
  let aimed = null;
  let segment = -1;
  const attempts = [];
  for (const candidate of lines) {
    const firstSpan = candidate.owners
      .map((owner, i) => i)
      .filter((i) => i + 1 < candidate.points.length && candidate.owners[i] === `m#${CAJON_GIRDER[0]}` && candidate.owners[i + 1] === candidate.owners[i]);
    const middle = firstSpan[firstSpan.length >> 1];
    const order = firstSpan.slice().sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle));
    for (const i of order.slice(0, 6)) {
      const a = candidate.points[i];
      const b = candidate.points[i + 1];
      const found = await aimAt([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], b);
      if (found.miss) {
        attempts.push(found.miss);
        continue;
      }
      await move(found.at);
      const shown = await waitFor(
        `(() => { const l = document.querySelector('.measure-hover-edge'); return document.querySelector('.measure-snap[data-kind="edge"]') && l ? ['x1', 'y1', 'x2', 'y2'].map((k) => +l.getAttribute(k)) : null; })()`,
        4000
      );
      const [pa, pb] = [await ev(`${R}.project(${JSON.stringify(a)})`), await ev(`${R}.project(${JSON.stringify(b)})`)];
      const on = (q, r) => Math.hypot(q[0] - r.x, q[1] - r.y) < 2;
      const same =
        shown && pa && pb && ((on(shown.slice(0, 2), pa) && on(shown.slice(2), pb)) || (on(shown.slice(0, 2), pb) && on(shown.slice(2), pa)));
      if (same) {
        line = candidate;
        aimed = found;
        segment = i;
        break;
      }
      attempts.push(
        shown ? `another edge shown ${shown.map(Math.round)}` : `no edge hover, snap ${await ev(`document.querySelector('.measure-snap')?.dataset.kind ?? 'none'`)}`
      );
    }
    if (line) break;
  }
  check('B2a the edge under the pointer is shown, the very segment aimed at, before the click', Boolean(line), {
    line: line && `${line.length.toFixed(3)} m, ${line.points.length} points`,
    segment,
    elevation: aimed?.elevation,
    attempts: line ? attempts.length : attempts
  });
  if (!line) throw new Error('no visible girder edge to click');
  const expectedRows = line.points.map((p) => p.map(mm).join(','));
  await click(aimed.at);
  const chainText = await waitFor(
    `(() => { const r = document.querySelector('.measure-result[data-kind="chain"]'); return r && !document.querySelector('.measure-tracing') ? r.querySelector('.measure-value').textContent : null; })()`,
    60000
  );
  const wantChain = `${line.length.toFixed(3)} m · ${line.points.length} puntos`;
  check('B2b a click gives that whole line through the seven segments, as the kernel traces it', chainText === wantChain, { chainText, wantChain });

  // B3: the corner at the start of that segment, read out under the pointer, then kept.
  await setTool('coordinate');
  const corner = line.points[segment];
  const cornerAim = await aimAt(corner, line.points[segment + 1]);
  let hoverText = null;
  if (cornerAim.at?.inside) {
    await move(cornerAim.at);
    hoverText = await waitFor(
      `(() => { const l = document.querySelector('.measure-hover-label'); return document.querySelector('.measure-snap[data-kind="vertex"]') && l ? l.innerText : null; })()`,
      4000
    );
  }
  const want = { x: `X ${mm(corner[0])}`, y: `Y ${mm(corner[1])}`, z: `Z ${mm(corner[2])}` };
  const hoverLines = hoverText?.split('\n').map((s) => s.trim()).filter(Boolean) ?? [];
  check('B3a the corner under the pointer reads its X, Y and Z to the millimetre', hoverLines.join('|') === [want.x, want.y, want.z, 'vértice'].join('|'), {
    hoverLines,
    want,
    miss: cornerAim.miss
  });
  if (cornerAim.at?.inside) await click(cornerAim.at);
  const kept = await waitFor(
    `(() => { const r = document.querySelector('.measure-result[data-kind="coordinate"] .measure-value'); const l = document.querySelector('.measure-label[data-kind="coordinate"]'); return r && l ? { value: r.textContent, label: l.innerText } : null; })()`,
    10000
  );
  check(
    'B3b the click keeps it, in the list and on screen',
    kept?.value === `${want.x} · ${want.y} · ${want.z}` && kept?.label.split('\n').map((s) => s.trim()).join('|') === [want.x, want.y, want.z].join('|'),
    kept
  );

  // B4
  await ev(`(() => { delete window.__gubim_last_coordinates_csv__; document.querySelector('.coordinates-csv-btn').click(); return true; })()`);
  const csv = await waitFor(`window.__gubim_last_coordinates_csv__ ?? null`, 20000);
  const rows = csv ? csv.content.replace(/^﻿/, '').split('\r\n') : [];
  const cells = rows.map((r) => r.split(','));
  const chainRows = cells.filter((c) => c[1] === 'Línea de arista');
  const chainXyz = chainRows.map((c) => c.slice(3, 6).join(','));
  const sameOrder =
    chainXyz.join('|') === expectedRows.join('|') || chainXyz.join('|') === [...expectedRows].reverse().join('|');
  const pointRow = cells.find((c) => c[1] === 'Coordenadas');
  const segmentIds = new Set(chainRows.map((c) => c[10]));
  let downloaded = null;
  for (let i = 0; i < 50 && !downloaded; i++) {
    const name = readdirSync(downloads).find((n) => n.endsWith('.csv'));
    if (name) downloaded = readFileSync(path.join(downloads, name), 'utf8');
    else await sleep(200);
  }
  check(
    'B4 the CSV has the corner and every point of the line in order, each with its segment; the download is that file',
    rows[0] === 'Medición,Tipo,Punto,X,Y,Z,Ajuste,Modelo,Clase IFC,Nombre,GlobalId' &&
      rows.length === 2 + line.points.length &&
      pointRow?.slice(3, 6).join(',') === corner.map(mm).join(',') &&
      pointRow?.[6] === 'vértice' &&
      sameOrder &&
      chainRows.every((c) => c[6] === 'línea de arista' && c[8] === 'IfcBeam' && c[9].startsWith('Viga cajón') && c[10].length === 22) &&
      segmentIds.size === CAJON_GIRDER.length &&
      downloaded === csv.content,
    { rows: rows.length, header: rows[0], pointRow, segments: segmentIds.size, sameOrder, downloaded: downloaded?.length, filename: csv?.filename }
  );

  // B5
  await openFile(PREFAB);
  const both = await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 2`, 180000);
  check('B5 the precast girder bridge opens beside it', Boolean(both), {});

  // B6
  await frames(4);
  check('B6 no console errors', errors.length === 0, { errors: errors.slice(0, 5) });
} catch (error) {
  check('B0 run', false, { error: String(error?.stack ?? error) });
} finally {
  cdp.close();
  try {
    proc.kill();
  } catch {}
}

const passed = results.filter(Boolean).length;
console.log(`bridges-check ${mode}: ${passed}/${results.length} passed`);
process.exit(passed === results.length && existsSync(outDir) ? 0 : 1);
