// Browser E2E check for A1: Galicia flag dark-mode palette (#0099CC / #005BBF),
// live rendered WCAG 2.1 AA contrast, CAD keyboard shortcuts, tablist arrow nav,
// Escape dialog dismissal, and zero console errors.
// Usage: node a11y-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL = path.resolve(REPO, 'public/samples/SimpleWall.ifc');

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9390 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-a11y-${mode}`)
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

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(
    `!!window.__gubim_dev__ && !!window.__gubim_kernel__ && !!window.__gubim_dev__.activeRenderer && !!document.querySelector('input[type=file][accept=".ifc"]')`
  );
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: 'input[type=file][accept=".ifc"]'
  });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [MODEL] });
  await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 1`);
  await frames(4);

  // A1: Galicia dark-mode palette & live computed WCAG 2.1 AA contrast ratios in the DOM
  const palette = await ev(`(() => {
    const cs = getComputedStyle(document.documentElement);
    const parseRgb = (s) => {
      const m = s.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
      return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] !== undefined ? +m[4] : 1 } : null;
    };
    const comp = (fg, bg) => fg.a >= 1 ? fg : {
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1
    };
    const lum = (c) => {
      const ch = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
      return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
    };
    const cr = (fg, bg) => {
      const l1 = lum(comp(fg, bg)), l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const bodyBg = parseRgb(getComputedStyle(document.body).backgroundColor);
    const primaryBtn = document.querySelector('.btn-primary');
    const primaryStyle = getComputedStyle(primaryBtn);
    const titleEl = document.querySelector('.brand-title');
    const titleStyle = getComputedStyle(titleEl);
    const dockBtn = document.querySelector('[data-testid="dock-display"]');
    const dockStyle = getComputedStyle(dockBtn);
    const dockBarBg = parseRgb(getComputedStyle(document.querySelector('[data-testid="bottom-dock"]')).backgroundColor);
    return {
      celeste: cs.getPropertyValue('--galicia-celeste').trim().toLowerCase(),
      royal: cs.getPropertyValue('--galicia-blue').trim().toLowerCase(),
      primaryBtnBg: primaryStyle.backgroundColor,
      primaryBtnContrast: +cr(parseRgb(primaryStyle.color), parseRgb(primaryStyle.backgroundColor)).toFixed(2),
      brandTitleContrast: +cr(parseRgb(titleStyle.color), bodyBg).toFixed(2),
      dockBtnContrast: +cr(parseRgb(dockStyle.color), comp(dockBarBg, bodyBg)).toFixed(2)
    };
  })()`);
  check(
    'A1 Galicia dark-mode palette and live WCAG AA contrast',
    palette.celeste === '#0099cc' &&
      palette.royal === '#005bbf' &&
      palette.primaryBtnBg === 'rgb(0, 91, 191)' &&
      palette.primaryBtnContrast >= 4.5 &&
      palette.brandTitleContrast >= 4.5 &&
      palette.dockBtnContrast >= 4.5,
    palette
  );

  // Capture visual screenshot of the Galicia dark-mode workspace
  const { data: shotData } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `a11y-${mode}-workspace.png`), Buffer.from(shotData, 'base64'));

  // A2: CAD keyboard shortcuts: M opens measure dock, Escape closes it, 2 sets top camera preset
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true })); true`);
  await frames(2);
  const measureOpened = await ev(`document.querySelector('[data-testid="dock-popover"]')?.getAttribute('data-tool') ?? null`);
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await frames(2);
  const afterEsc = await ev(`!!document.querySelector('[data-testid="dock-popover"]')`);
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true })); true`);
  await frames(3);
  const topLook = await ev(`(() => { const p = window.__gubim_dev__.renderer.getCameraPose(); return { elev: +p.elevation.toFixed(2) }; })()`);
  check(
    'A2 CAD shortcuts M, Escape, and 2 (top preset)',
    measureOpened === 'measure' && afterEsc === false && topLook.elev > 1.3,
    { measureOpened, afterEsc, topLook }
  );

  // A3: Tablist arrow-key navigation on left rail (ArrowDown) & right inspector (ArrowRight)
  const tabNav = await ev(`(() => {
    const leftModels = document.querySelector('[data-testid="tab-models"]');
    leftModels.focus();
    leftModels.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const leftActive = document.activeElement?.getAttribute('data-testid');
    const leftSelected = document.querySelector('[data-testid="tab-tree"]')?.getAttribute('aria-selected');

    const rightProps = document.querySelector('[data-testid="tab-props"]');
    rightProps.focus();
    rightProps.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const rightActive = document.activeElement?.getAttribute('data-testid');
    // RIGHT_TABS order (workspaceStore.ts): props, qto, schedule4d, dxf, ids, bcf.
    const rightSelected = document.querySelector('[data-testid="tab-qto"]')?.getAttribute('aria-selected');
    return { leftActive, leftSelected, rightActive, rightSelected };
  })()`);
  check(
    'A3 ARIA tablist arrow-key navigation (left rail & right inspector)',
    tabNav.leftActive === 'tab-tree' &&
      tabNav.leftSelected === 'true' &&
      tabNav.rightActive === 'tab-qto' &&
      tabNav.rightSelected === 'true',
    tabNav
  );

  // A4: About modal dialog ARIA & Escape key dismissal
  await ev(`[...document.querySelectorAll('header button')].find((b) => /Acerca/.test(b.textContent))?.click(); true`);
  await frames(2);
  const modalOpen = await ev(`(() => {
    const d = document.querySelector('[role="dialog"][aria-modal="true"]');
    return { present: !!d, labelledBy: d?.getAttribute('aria-labelledby') ?? null };
  })()`);
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await frames(2);
  const modalClosed = await ev(`!document.querySelector('[role="dialog"][aria-modal="true"]')`);
  check(
    'A4 About modal opens with aria-modal/aria-labelledby and closes on Escape',
    modalOpen.present && modalOpen.labelledBy === 'about-modal-title' && modalClosed,
    { modalOpen, modalClosed }
  );

  // A5: Input field focus guard: pressing M inside Search input must NOT open Measure dock
  await ev(`document.querySelector('[data-testid="tab-search"]').click(); true`);
  await frames(2);
  const inputGuard = await ev(`(() => {
    const input = document.querySelector('.search-panel input');
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    return { dockOpen: !!document.querySelector('[data-testid="dock-popover"]') };
  })()`);
  check('A5 Shortcut guard ignores keystrokes inside form inputs', inputGuard.dockOpen === false, inputGuard);

  // A7: long property and attribute values wrap inside their card instead of being cut off
  await ev(`document.querySelector('[data-testid="tab-models"]').click(); true`);
  const { root: root2 } = await cdp.send('DOM.getDocument');
  const { nodeId: input2 } = await cdp.send('DOM.querySelector', { nodeId: root2.nodeId, selector: 'input[type=file][accept=".ifc"]' });
  await cdp.send('DOM.setFileInputFiles', { nodeId: input2, files: [path.resolve(REPO, 'test/fixtures/ifc4x3-building-structural.ifc')] });
  await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 2`);
  await ev(`window.__gubim_dev__.renderer.fitToView(); window.__gubim_dev__.renderer.setViewPreset('iso'); true`);
  await frames(5);
  // #93 is the front wall of the house: click a visible triangle of it.
  const wall = await ev(`(async () => {
    const r = window.__gubim_dev__.renderer, id = [...window.__gubim_dev__.activeRenderer.models.keys()][1];
    const m = await window.__gubim_kernel__.elementMesh(id, 93);
    const b = document.querySelector('canvas.bim-viewport').getBoundingClientRect();
    for (let i = 0; i < m.indices.length; i += 3) {
      const c = [0, 1, 2].map((k) => (m.positions[3 * m.indices[i] + k] + m.positions[3 * m.indices[i + 1] + k] + m.positions[3 * m.indices[i + 2] + k]) / 3);
      const p = r.project(c), hit = p && (await r.pick(p.x, p.y));
      if (hit?.modelId === id && hit.expressId === 93) return { x: b.left + p.x, y: b.top + p.y };
    }
    return null;
  })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...wall, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...wall, button: 'left', clickCount: 1 });
  await waitFor(`document.querySelectorAll('.pset-card table').length > 1`, 8000);
  const cut = await ev(`[...document.querySelectorAll('.pset-card')].filter((c) => c.scrollWidth > c.clientWidth).map((c) => [c.querySelector('.pset-header').textContent, c.clientWidth, c.scrollWidth])`);
  check('A7 property values are not cut off', cut.length === 0, cut);

  // A8: in a narrow window the dock stays inside the viewport and nothing covers the status message
  await ev(`import('/src/ui/stores/index.ts').then(({ workspaceStore }) => { workspaceStore.setStatusText('ifc4x3-building-structural.ifc '.repeat(3)); return true; })`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
  await frames(5);
  const narrow = await ev(`(() => {
    const box = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    const hit = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    const view = box('.canvas-container'), dock = box('[data-testid="bottom-dock"]'), pill = box('[data-testid="status-pill"]');
    return {
      dockInside: dock.l >= view.l && dock.r <= view.r,
      pillInside: pill.l >= view.l && pill.r <= view.r,
      pillClear: !['.viewport-overlay-toolbar', '[data-testid="bottom-dock"]', '.view-cube-widget'].some((q) => hit(pill, box(q))),
      named: [...document.querySelectorAll('[data-testid="bottom-dock"] button')].every((b) => b.title)
    };
  })()`);
  const { data: narrowShot } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `a11y-${mode}-narrow.png`), Buffer.from(narrowShot, 'base64'));
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await frames(3);
  check('A8 narrow window keeps the dock and the status message clear', Object.values(narrow).every(Boolean), narrow);
  await ev(`import('/src/ui/stores/index.ts').then(({ workspaceStore }) => { workspaceStore.setStatusText(''); return true; })`);

  // A9: loading and removing a model is told to screen readers, not over the 3D view
  const status = () => ev(`['quiet-status', 'status-pill'].map((id) => document.querySelector('[data-testid="' + id + '"]')?.textContent ?? '')`);
  const messages = [await status()];
  for (let i = 0; i < 2; i++) {
    await ev(`[...document.querySelectorAll('.model-card button')].filter((b) => /Retirar/.test(b.title)).pop().click(); true`);
    await frames(3);
    messages.push(await status());
  }
  check('A9 screen readers hear of models loaded and removed', messages[0][0].startsWith('ifc4x3-building-structural.ifc cargado') && messages[0][1] === '' && messages[1][0] === 'ifc4x3-building-structural.ifc retirado.' && messages[1][1] === '' && messages[2][1].startsWith('Listo'), messages);

  // A10: the page declares an icon that exists
  const icon = await ev(`(async () => { const l = document.querySelector('link[rel="icon"]'); if (!l) return null; const r = await fetch(l.href); return { ok: r.ok, type: r.headers.get('content-type') }; })()`);
  check('A10 page icon', !!icon?.ok && /^image\//.test(icon.type), icon);
} catch (err) {
  check('HARNESS', false, String(err?.stack ?? err));
} finally {
  check('A6 no console errors', errors.length === 0, errors.slice(0, 5));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`a11y ${mode}: ${results.length - failed}/${results.length} pass`);
  process.exitCode = failed ? 1 : 0;
  cdp.close();
  proc.kill();
}
