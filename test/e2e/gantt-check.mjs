// Browser E2E check for the Gantt planner inside the viewer: P6 import, selection, bulk edit, outline,
// quality check, time-location chart over a LandXML alignment, and the printed PDF.
// Usage: node gantt-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL = path.resolve(REPO, 'public/samples/SimpleWall.ifc');

// Along the wall (X = -2..+2, Y = 0): the wall is between stations 108 and 112.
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

const XER = [
  'ERMHDR\t19.12',
  '%T\tPROJECT', '%F\tproj_id\tproj_short_name', '%R\t1\tNorth', '%R\t2\tSouth',
  '%T\tPROJWBS', '%F\twbs_id\tproj_id\tproj_node_flag\twbs_name\tparent_wbs_id',
  '%R\t10\t1\tY\tNorth\t', '%R\t11\t1\tN\tWalls\t10', '%R\t12\t1\tN\tRoof\t10', '%R\t20\t2\tY\tSouth\t',
  '%T\tTASK', '%F\ttask_id\tproj_id\twbs_id\ttask_type\ttask_code\ttask_name\ttarget_drtn_hr_cnt\tearly_start_date',
  '%R\t1\t1\t11\tTT_Task\tA100\tBuild wall\t40\t2026-01-05 08:00',
  '%R\t2\t1\t11\tTT_Task\tA110\tPaint wall\t40\t2026-01-07 08:00',
  '%R\t3\t1\t12\tTT_Task\tA200\tRoof\t80\t2026-01-12 08:00',
  '%R\t4\t1\t12\tTT_LOE\tA900\tSupervision\t80\t2026-01-05 08:00',
  '%R\t5\t2\t20\tTT_Task\tS100\tSouth work\t8\t2026-02-02 08:00',
  '%E'
].join('\r\n');
const xmlPath = path.join(outDir, `gantt-axis-${mode}.xml`);
const xerPath = path.join(outDir, `gantt-plan-${mode}.xer`);
writeFileSync(xmlPath, LANDXML, 'utf8');
writeFileSync(xerPath, XER, 'latin1');
const downloads = path.resolve(outDir, `downloads-gantt-${mode}`);
rmSync(downloads, { recursive: true, force: true });
mkdirSync(downloads, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9450 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-gantt-${mode}`)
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


const q = (id) => `[data-testid="${id}"]`;
const click = (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
const setValue = (selector, value, event = 'change') =>
  ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true })); return true; })()`);
const steps = () =>
  ev(`(async () => (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule.steps
    .map((s) => [s.id, s.phase, s.start_date]))()`);
const selected = () =>
  ev(`[...document.querySelectorAll('[role=row][aria-selected=true]')].map((r) => r.dataset.stepId)`);
async function mouse(selector, { modifiers = 0, dy = 0 } = {}) {
  const [x, y] = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  const send = (type, at, buttons) =>
    cdp.send('Input.dispatchMouseEvent', { type, x, y: at, button: 'left', buttons, clickCount: 1, modifiers });
  await send('mousePressed', y, 1);
  if (dy) {
    await send('mouseMoved', y + dy / 2, 1);
    await send('mouseMoved', y + dy, 1);
  }
  await send('mouseReleased', y + dy, 0);
  await frames(3);
}
async function key(name, code, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers });
  }
  await frames(3);
}
const MONTHS = 'ene feb mar abr may jun jul ago sept oct nov dic'.split(' ');
/** The dates that a text shows, `05 ene 2026`, as ISO. */
const isoIn = (text) => [...text.matchAll(/(\d\d) (\p{L}+) (\d{4})/gu)].map(([, d, m, y]) => `${y}-${String(MONTHS.indexOf(m) + 1).padStart(2, '0')}-${d}`);
const shot = async (name) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `gantt-${mode}-${name}.png`), Buffer.from(data, 'base64'));
};
const row = (id, cell = 'count') => `${q('gantt-row')}[data-step-id="${id}"] [data-column="${cell}"]`;

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && !!window.__gubim_kernel__ && !!document.querySelector('${q('landxml-file-input')}')`);
  await setFile('input[type=file][accept=".ifc"]', MODEL);
  await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 1`);
  await setFile(q('landxml-file-input'), xmlPath);
  await waitFor(`document.querySelectorAll('${q('alignment-card')}').length === 1`);

  await click('.tab-s4d');
  await setFile('.s4d-panel input[type=file]', xerPath);
  await waitFor(`!!document.querySelector('${q('s4d-xer-project')}')`, 10000);
  const north = await steps();
  const notice = await ev(`document.querySelector('.s4d-panel ${q('s4d-import-report')}').textContent`);
  await setValue(q('s4d-xer-project'), '2');
  await frames();
  const south = await steps();
  await setValue(q('s4d-xer-project'), '1');
  await frames();
  check(
    'G1 a P6 file loads its first project, says what it left out, and lets the user pick another',
    north.map((s) => s[0]).join() === 'A100,A110,A200' && north[0][1] === 'Walls' && /1/.test(notice) &&
      south.map((s) => s[0]).join() === 'S100' && (await steps()).length === 3,
    { north, south, notice }
  );

  // Two tasks work on the wall, on dates that overlap.
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    for (const id of ['A100', 'A110']) s.upsertStep({ ...s.getState().schedule.steps.find((x) => x.id === id), ifc_classes: ['IfcWall', 'IfcWallStandardCase'] });
    return true; })()`);
  // A measuring tool chosen while a crane waits for its place takes the next click.
  const picks = (then) => ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const { workspaceStore: w } = await import('/src/ui/stores/workspaceStore.ts'); ${then}
    return { picking: s.getState().pickingEquipmentId, pointer: __gubim_dev__.renderer.pointerMode, base: s.getState().schedule.site_equipment?.[0]?.base }; })()`);
  await picks(`s.upsertEquipment({ id: 'E1', name: 'Crane', kind: 'mobile-crane', base: [50, 50, 0], boomPivotHeightM: 2,
    maxBoomLengthM: 30, maxRadiusM: 25, minRadiusM: 3, maxTipHeightM: 30, boomRadiusM: 1 });
    if (w.getState().activeDockTool !== 'measure') w.toggleDockTool('measure');`);
  await click(q('s4d-subtab-checks'));
  await waitFor(`!!document.querySelector('[data-eq-id="E1"] .btn-icon') && !!document.querySelector('.measure-mode')`, 5000);
  await click('[data-eq-id="E1"] .btn-icon');
  await frames();
  const waiting = await picks('');
  await setValue('.measure-mode', await ev(`document.querySelector('.measure-mode').options[1].value`));
  await frames();
  const measuring = await picks('');
  await mouse('canvas');
  await sleep(500);
  const clicked = await picks('');
  check(
    'G7 choosing a measuring tool ends the placing of equipment',
    waiting.picking === 'E1' && !measuring.picking && measuring.pointer === 'measure' && clicked.base.join() === '50,50,0',
    { waiting, measuring, clicked }
  );
  await setValue('.measure-mode', '');
  await picks(`s.removeEquipment('E1'); w.closeDockTool();`);

  // Without a user gesture the browser blocks the second window, so the planner opens in the viewer.
  await ev(`window.open = () => null; true`);
  await click(q('s4d-detach-gantt-btn'));
  await waitFor(`document.querySelectorAll('${q('gantt-row')}').length === 3`, 10000);
  // Docked under the model, as the first time in any computer; the checks need the whole table.
  await click(q('gantt-maximise'));

  await mouse(row('A100'));
  await mouse(row('A200'), { modifiers: 2 });
  const two = await selected();
  await setValue(q('gantt-bulk-days'), '7', 'input');
  await click(q('gantt-bulk-move'));
  await frames();
  const moved = await steps();
  await key('Escape', 27);
  const one = await selected();
  check(
    'G2 several tasks move together, and Escape leaves one selected without closing the planner',
    two.join() === 'A100,A200' && moved.map((s) => s[2]).join() === '2026-01-12,2026-01-07,2026-01-19' &&
      one.join() === 'A200' && (await ev(`!!document.querySelector('${q('gantt-workspace')}')`)),
    { two, moved, one }
  );
  await click(q('gantt-undo'));

  await mouse(`${q('gantt-row')}[data-step-id="A110"] ${q('gantt-row-handle')}`, { dy: -40 });
  const dragged = await steps();
  await click(q('gantt-undo'));
  check(
    'G3 dragging a row by its number reorders the plan',
    dragged.map((s) => s[0]).join() === 'A110,A100,A200',
    dragged
  );

  await click(q('gantt-quality'));
  await waitFor(`!!document.querySelector('${q('gantt-quality-panel')} [role=listitem] button')`, 5000);
  const phase = `[class*=phaseRow] button[aria-expanded="true"]`;
  while (await ev(`!!document.querySelector('${phase}')`)) await click(phase); // everything closed
  await frames();
  const closed = await ev(`document.querySelectorAll('${q('gantt-row')}').length`);
  const target = await ev(`document.querySelector('${q('gantt-quality-panel')} [role=listitem] button').textContent`);
  await click(`${q('gantt-quality-panel')} [role=listitem] button`);
  await frames(4);
  const shown = await selected();
  await shot('quality');
  check(
    'G4 the quality check lists open tasks, and choosing one opens its group and selects it',
    closed === 0 && shown.length === 1 && target.includes(shown[0]),
    { closed, target, shown }
  );
  await click(q('gantt-quality'));

  await click(q('gantt-time-location'));
  await waitFor(`document.querySelectorAll('${q('gantt-time-location-view')} svg [role=button]').length === 2`, 15000);
  const labels = await ev(`[...document.querySelectorAll('${q('gantt-time-location-view')} svg [role=button]')].map((g) => g.getAttribute('aria-label'))`);
  // The painters follow the masons 1.6 m behind: no conflict until more distance is asked for, or
  // until one of the works is fixed.
  const pairCount = () => ev(`document.querySelectorAll('${q('gantt-time-location-view')} button[title]').length`);
  const pairs = [await pairCount()];
  await setValue(q('gantt-crew-distance'), '3');
  await frames();
  pairs.push(await pairCount());
  await setValue(q('gantt-crew-distance'), '0');
  await frames();
  pairs.push(await pairCount());
  await ev(`document.querySelector('${q('gantt-time-location-view')} svg [aria-label^="Paint wall"]')
    .dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor(`!!document.querySelector('${q('gantt-advance')}')`, 5000);
  await setValue(q('gantt-advance'), 'fixed');
  await frames();
  pairs.push(await pairCount());
  await shot('time-location');
  const axisInView = await ev(`(() => { const svg = document.querySelector('${q('gantt-time-location-view')} svg[role=group]');
    return svg.getBoundingClientRect().bottom <= svg.parentElement.getBoundingClientRect().bottom + 1; })()`);
  check(
    'G5 the time-location chart places the wall between stations 108 and 112 and reports crews too near and fixed works',
    labels.every((l) => /0\+108/.test(l) && /0\+112/.test(l)) && pairs.join() === '0,1,0,1' && axisInView,
    { labels, pairs, axisInView }
  );
  await click(q('gantt-time-location'));
  await waitFor(`!!document.querySelector('${q('gantt-timeline')}')`, 5000);

  await click(q('gantt-print-btn'));
  await click(q('gantt-print-go'));
  let pdf;
  for (let i = 0; i < 100 && !pdf; i++) {
    const name = readdirSync(downloads).find((f) => f.endsWith('.pdf'));
    if (name && existsSync(path.join(downloads, name))) pdf = readFileSync(path.join(downloads, name));
    else await sleep(100);
  }
  const text = pdf?.toString('latin1') ?? '';
  check(
    'G6 printing saves a PDF with the tasks',
    text.startsWith('%PDF-1.4') && text.trimEnd().endsWith('%%EOF') && text.includes('Build wall') && text.includes('/Count 1 '),
    { bytes: pdf?.length }
  );

  // Two tasks on the wall get an output, are measured and take their durations from it.
  const wallVolume = 2.809; // NetVolume of #235 in the file, 2.809478 m³, to the litre
  const work = () => ev(`(async () => (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule.steps
    .map((s) => [s.id, s.duration_days, s.production?.quantity ?? null]))()`);
  await mouse(row('A100'));
  await mouse(row('A110'), { modifiers: 2 });
  await setValue(q('gantt-bulk-field'), 'production');
  await frames();
  await setValue(q('gantt-bulk-rate'), String(wallVolume / 2.5), 'input');
  await click(q('gantt-bulk-apply'));
  await waitFor(`document.querySelectorAll('${q('gantt-duration-review')}').length === 2 && !document.querySelector('${q('gantt-durations-apply')}').disabled`, 20000);
  const waitingWork = await work();
  await shot('durations');
  await click(q('gantt-durations-apply'));
  await frames();
  const applied = await work();
  await click(q('gantt-undo'));
  await frames();
  const undone = await work();
  await click('[data-testid="gantt-redo"]');
  await frames();
  await ev(`document.querySelector('${q('gantt-bar')}[data-step-id="A100"] [role=button]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true`);
  await waitFor(`!!document.querySelector('${q('gantt-editor-measure-btn')}')`, 5000);
  await setValue(q('gantt-editor-crews'), '3', 'input');
  await setValue(q('gantt-editor-quantity'), '0', 'input');
  await click(q('gantt-editor-measure-btn'));
  await waitFor(`!!document.querySelector('${q('gantt-editor-use-days')}')`, 20000);
  const calculated = await ev(`document.querySelector('${q('gantt-editor-calculated')}').textContent`);
  await ev(`document.querySelector('${q('gantt-editor-production')}').scrollIntoView({ block: 'center' }); true`);
  await shot('production');
  await click(q('gantt-editor-use-days'));
  await click(q('gantt-editor-save'));
  await frames();
  const saved = await work();
  const near = (v) => Math.abs(v - wallVolume) < 0.001;
  check(
    'G9 durations come from the wall volume, only when applied, and one undo takes them all back',
    waitingWork.map((s) => s[1]).join() === '5,5,10' && applied.map((s) => s[1]).join() === '3,3,10' && near(applied[0][2]) &&
      JSON.stringify(undone) === JSON.stringify(waitingWork) && /→ 1 día$/.test(calculated) && saved[0][1] === 1 && near(saved[0][2]),
    { wallVolume, waitingWork, applied, undone, calculated, saved }
  );

  // Two baselines with a longer task between them: the chosen one is the one the chart compares with.
  const lines = () => ev(`(async () => { const s = (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule;
    const w = document.querySelector('${q('gantt-baseline-bar')}')?.getBoundingClientRect().width ?? 0;
    return { active: s.baseline?.name ?? null, days: s.baseline?.steps.A100.duration_days ?? null, names: (s.baselines ?? []).map((b) => b.name), width: Math.round(w) }; })()`);
  await click(q('gantt-tracking-btn'));
  await click(q('gantt-baseline-save'));
  await frames();
  const oneLine = await lines();
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    s.batchUpdateSteps(s.getState().schedule.steps.map((x) => (x.id === 'A100' ? { ...x, duration_days: 4 } : x))); return true; })()`);
  await frames();
  await click(q('gantt-baseline-save'));
  await frames();
  const twoLines = await lines();
  await setValue(q('gantt-baseline-active'), 'B1');
  await frames();
  await setValue(q('gantt-baseline-name'), 'Contrato');
  await frames();
  const chosen = await lines();
  await shot('baselines');
  await click(q('gantt-baseline-clear'));
  await frames();
  const left = await lines();
  await click(q('gantt-baseline-clear'));
  await frames();
  const none = await lines();
  await click(q('gantt-tracking-btn'));
  await frames();
  check(
    'G10 several baselines: saved, chosen, renamed and removed, and the chart follows the active one',
    oneLine.days === 1 && oneLine.names.length === 1 && twoLines.days === 4 && twoLines.names.length === 2 &&
      chosen.active === 'Contrato' && chosen.days === 1 && chosen.names[0] === 'Contrato' &&
      chosen.width > 0 && twoLines.width > chosen.width * 2 && left.days === 4 && left.names.length === 1 &&
      none.active === null && none.names.length === 0,
    { oneLine, twoLines, chosen, left, none }
  );

  // What a drag shows is what is saved, also when an FF link or the work done decides the dates.
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const step = (id, over) => ({ id, name: id, phase: 'P', kind: 'construct', duration_days: 5, start_date: '2026-01-05',
      end_date: '2026-01-10', depends_on: [], lag_days: 0, ifc_guids: [], ...over });
    s.setSchedule({ version: '1.0', project_name: 'x', start_date: '2026-01-05', status_date: '2026-01-09', steps: [
      step('A', { duration_days: 20 }), step('FF', { links: [{ pred_id: 'A', type: 'FF', lag_days: 0 }] }),
      step('HALF', { duration_days: 10, actual_start: '2026-01-05', percent_complete: 50 })] }); return true; })()`);
  await waitFor(`document.querySelectorAll('${q('gantt-bar')}').length === 3`, 5000);
  const dates = async (id) => isoIn(await ev(`document.querySelector('${q('gantt-bar')}[data-step-id="${id}"] [role=button]').title`)).slice(0, 2).join();
  const drags = {};
  for (const id of ['FF', 'HALF']) {
    const [x, y] = await ev(`(() => { const el = document.querySelector('${q('gantt-bar')}[data-step-id="${id}"] ${q('gantt-resize-end')}');
      el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const send = (type, dx, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x: x + dx, y, button: 'left', buttons, clickCount: 1 });
    const before = await dates(id);
    await send('mousePressed', 0, 1);
    await send('mouseMoved', 40, 1);
    await send('mouseMoved', 120, 1);
    await frames();
    const shown = await dates(id);
    await send('mouseReleased', 120, 0);
    await frames();
    drags[id] = { before, shown, saved: await dates(id) };
  }
  check(
    'G8 dragging a finish shows the dates that are saved',
    Object.values(drags).every((d) => d.shown === d.saved && d.shown !== d.before),
    drags
  );

  // Two branches into an end: paths, why a date, and a comparison with a baseline and with a file.
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const step = (id, days, preds, over) => ({ id, name: 'Task ' + id, phase: 'P', kind: 'construct', duration_days: days, start_date: '2026-01-05',
      end_date: '2026-01-10', depends_on: [], links: preds.map((pred_id) => ({ pred_id, type: 'FS', lag_days: 0 })), lag_days: 0, ifc_guids: [], ...over });
    s.setSchedule({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps: [
      step('A', 2, []), step('LONG', 6, ['A']), step('SHORT', 3, ['A']), step('END', 1, ['LONG', 'SHORT'])] }); return true; })()`);
  await waitFor(`document.querySelectorAll('${q('gantt-bar')}').length === 4`, 5000);
  const faded = () => ev(`[...document.querySelectorAll('${q('gantt-bar')}')].filter((b) => getComputedStyle(b).opacity !== '1').map((b) => b.dataset.stepId).join()`);
  const panel = (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`);
  await click(q('gantt-paths'));
  await waitFor(`!!document.querySelector('${q('gantt-paths-panel')} button[aria-pressed]')`, 5000);
  const none0 = await faded();
  await click(`${q('gantt-paths-panel')} button[aria-pressed]`);
  await frames();
  const onFirst = await faded();
  await shot('paths');
  // SHORT becomes the long branch while the path is lit: the light must follow.
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    s.batchUpdateSteps(s.getState().schedule.steps.map((x) => (x.id === 'SHORT' ? { ...x, duration_days: 9 } : x))); return true; })()`);
  await frames();
  const afterEdit = await faded();
  await click(q('gantt-paths'));
  await frames();
  const closedPaths = [await faded(), await panel('gantt-paths-panel')];
  check(
    'G11 the first path is lit on the chart, follows a change of the plan, and goes out with its panel',
    none0 === '' && onFirst === 'SHORT' && afterEdit === 'LONG' && closedPaths[0] === '' && closedPaths[1] === null,
    { none0, onFirst, afterEdit, closedPaths }
  );

  await mouse(row('END'));
  await frames();
  await click(q('gantt-drivers'));
  await frames();
  const whyEnd = await panel('gantt-drivers-panel');
  await shot('drivers');
  await click(`${q('gantt-drivers-panel')} section button`);
  await frames();
  const whyPred = await panel('gantt-drivers-panel');
  check(
    'G12 why a task starts on its date, and choosing its predecessor explains that one',
    /Task END/.test(whyEnd) && /Task SHORT/.test(whyEnd) && /FC \(/.test(whyEnd) && /\+3 d de margen/.test(whyEnd) && /Task SHORT/.test(whyPred) && /Task A/.test(whyPred) && !/Task END/.test(whyPred),
    { whyEnd, whyPred }
  );

  await click(q('gantt-compare'));
  await frames();
  const noSource = await panel('gantt-compare-panel');
  await click(q('gantt-tracking-btn'));
  await click(q('gantt-baseline-save'));
  await click(q('gantt-tracking-btn'));
  await frames();
  const equal = await panel('gantt-compare-panel');
  const older = path.resolve(outDir, 'older-plan.json');
  const json = await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const { serializeScheduleJson } = await import('/src/domain/schedule4d/exchange.ts'); const p = s.getState().schedule;
    return serializeScheduleJson({ ...p, steps: p.steps.map((x) => (x.id === 'SHORT' ? { ...x, duration_days: 3 } : x)) }); })()`);
  writeFileSync(older, json);
  const { root: doc } = await cdp.send('DOM.getDocument');
  const { nodeId: input } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: q('gantt-compare-file') });
  await cdp.send('DOM.setFileInputFiles', { nodeId: input, files: [older] });
  await waitFor(`/older-plan/.test(document.querySelector('${q('gantt-compare-panel')}').textContent)`, 5000);
  const compared = await panel('gantt-compare-panel');
  const planKept = await ev(`(async () => (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule.steps.find((x) => x.id === 'SHORT').duration_days)()`);
  await shot('compare');
  check(
    'G13 the plan is compared with a baseline and with a file, which is only read',
    /Guarda una línea base/.test(noSource) && /Sin diferencias/.test(equal) && /Task SHORT/.test(compared) && /\+6 d/.test(compared) && /\+3 d/.test(compared) && planKept === 9,
    { noSource, equal, compared, planKept }
  );
  await click(q('gantt-compare'));

  // A task with its own calendar: made in the panel, given in the editor, dragged on the chart.
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const step = (id, over) => ({ id, name: 'Task ' + id, phase: 'P', kind: 'construct', duration_days: 6, start_date: '2026-01-05',
      end_date: '2026-01-13', depends_on: [], lag_days: 0, ifc_guids: [], ...over });
    s.setSchedule({ version: '1.0', project_name: 'x', start_date: '2026-01-05', calendar: { mode: 'workdays' }, steps: [
      step('A'), step('B'), step('C', { leveling: { start_date: '2026-01-15', original_date: '2026-01-05' } })] });
    s.setActiveDate('2026-01-05'); return true; })()`);
  await waitFor(`document.querySelectorAll('${q('gantt-bar')}').length === 3`, 5000);
  const own = () => ev(`(async () => { const s = (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule;
    return { calendars: (s.calendars ?? []).map((c) => [c.name, c.workdays]), steps: s.steps.map((x) => [x.start_date, x.end_date, x.calendar_id ?? '', x.leveling ? 'levelled' : '']) }; })()`);
  await click(q('gantt-calendars-open'));
  await click(q('gantt-calendars-add'));
  await frames();
  await setValue(q('gantt-calendars-name'), 'Hormigonado');
  await click(q('gantt-calendars-day-6'));
  await frames();
  await ev(`document.querySelector('${q('gantt-bar')}[data-step-id="B"] [role=button]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true`);
  await waitFor(`!!document.querySelector('${q('gantt-editor-calendar')}')`, 5000);
  await setValue(q('gantt-editor-calendar'), 'C1');
  await click(q('gantt-editor-save'));
  await frames();
  const given = await own();
  const shadedRows = await ev(`document.querySelectorAll('${q('gantt-row-shading')}').length`);
  const move = async (id, dx, scrolled) => {
    const [x, y] = await ev(`(() => { const el = document.querySelector('${q('gantt-bar')}[data-step-id="${id}"] [role=button]');
      if (${scrolled}) el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const send = (type, d, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x: x + d, y, button: 'left', buttons, clickCount: 1 });
    const before = await dates(id);
    await send('mousePressed', 0, 1);
    await frames();
    await send('mouseMoved', dx / 2, 1);
    await send('mouseMoved', dx, 1);
    await frames();
    const shown = await dates(id);
    await send('mouseReleased', dx, 0);
    await frames();
    return { before, shown, saved: await dates(id) };
  };
  const ownDrags = [await move('B', 75, false), await move('C', -45, false)];
  const dropped = await own();
  await shot('calendars');
  check(
    'G14 a task with its own calendar: its dates, its shading, and a drag that shows what is saved and ends levelling',
    given.calendars.length === 1 && given.calendars[0][0] === 'Hormigonado' && given.calendars[0][1].join() === '1,2,3,4,5,6' &&
      given.steps[0][1] === '2026-01-13' && given.steps[1].join() === '2026-01-05,2026-01-11,C1,' && shadedRows === 1 &&
      ownDrags.every((d) => d.shown === d.saved && d.shown !== d.before) && given.steps[2][3] === 'levelled' && dropped.steps[2][3] === '',
    { given, shadedRows, ownDrags, dropped }
  );
  // The date line is out of view: pressing a bar must not bring the chart back to it.
  const far = await move('B', 45, true);
  check('G15 a drag after scrolling away from the date line goes where the pointer goes', far.shown > far.before && far.shown === far.saved, far);

  await click(q('gantt-calendars-open'));
  await waitFor(`!!document.querySelector('${q('gantt-calendars-panel')}')`, 5000);
  await ev(`document.querySelectorAll('${q('gantt-calendars-item')}')[1].click(); true`);
  await frames();
  await click(q('gantt-calendars-delete'));
  await frames();
  const inUse = await panel('gantt-calendars-panel');
  await click(q('gantt-calendars-delete-confirm'));
  await frames();
  const without = await own();
  await click(q('gantt-undo'));
  await frames();
  const restored = await own();
  check(
    'G16 deleting a calendar says how many tasks use it, and one undo brings it back to them',
    /1 tarea lo usa/.test(inUse) && without.calendars.length === 0 && without.steps[1][2] === '' && restored.calendars.length === 1 && restored.steps[1][2] === 'C1',
    { inUse, without, restored }
  );

  // Two tasks need the one crane at the same time: the table says it, and the filter finds them.
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    s.batchUpdateSteps(s.getState().schedule.steps.map((x) => (x.id === 'A' ? { ...x, duration_days: 10 } : x))); return true; })()`);
  await click(q('gantt-calendars-panel') + ' button');
  await click(q('gantt-resources'));
  await click(q('gantt-resources-add-crew'));
  await frames();
  await setValue(q('gantt-resources-units'), '2');
  await click(q('gantt-resources-add-machine'));
  await frames();
  await setValue(q('gantt-resources-name'), 'Grúa');
  await frames();
  await mouse(row('A'));
  await mouse(row('B'), { modifiers: 2 });
  await setValue(q('gantt-bulk-field'), 'resource');
  await frames();
  await setValue(q('gantt-bulk-value'), 'R2');
  await click(q('gantt-bulk-apply'));
  await frames();
  await click(q('gantt-columns-btn'));
  await click(q('gantt-column-resources'));
  await click(q('gantt-columns-btn'));
  await frames();
  const used = () => ev(`(async () => { const s = (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule;
    return { resources: (s.resources ?? []).map((r) => [r.id, r.name, r.kind, r.units, (r.availability ?? []).length].join()), steps: s.steps.map((x) => (x.assignments ?? []).map((a) => a.resource_id + 'x' + a.units).join() + '/' + (x.production?.crew_id ?? '')) }; })()`);
  const marked = () => ev(`document.querySelectorAll('${q('gantt-row-overloaded')}').length`);
  const rowsShown = () => ev(`[...document.querySelectorAll('${q('gantt-row')}')].map((r) => r.dataset.stepId).join()`);
  const assigned = await used();
  const cells = await ev(`document.querySelector('${row('A', 'resources')}').textContent`);
  const short = await marked();
  await click(q('gantt-filter-overloaded'));
  await frames();
  const onlyShort = await rowsShown();
  await shot('resources');
  await click(q('gantt-filter-clear'));
  await frames();
  check(
    'G17 two resources, one given to two tasks at once: the rows that lack it are marked and filtered',
    assigned.resources.join(';') === 'R1,Cuadrilla 1,crew,2,0;R2,Grúa,machine,1,0' && assigned.steps.join(';') === 'R2x1/;R2x1/;/' &&
      cells === 'Grúa ×1' && short === 2 && onlyShort === 'A,B',
    { assigned, cells, short, onlyShort }
  );

  // More cranes from a date, and in the editor a crew for the output and more of it assigned.
  await setValue(q('gantt-resources-change-date'), '2026-01-01', 'input');
  await setValue(q('gantt-resources-change-units'), '2', 'input');
  await click(q('gantt-resources-change-add'));
  await frames();
  const enough = await marked();
  const stillChosen = await ev(`document.querySelector('${q('gantt-bulk-value')}').value`);
  await ev(`document.querySelector('${q('gantt-bar')}[data-step-id="C"] [role=button]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true`);
  await waitFor(`!!document.querySelector('${q('gantt-editor-add-resource')}')`, 5000);
  await setValue(q('gantt-editor-measure'), 'volume');
  await frames();
  await setValue(q('gantt-editor-rate'), '5', 'input');
  await setValue(q('gantt-editor-crew'), 'R1');
  await click(q('gantt-editor-add-resource'));
  await frames();
  await setValue(`${q('gantt-editor-assignment')} input`, '', 'input');
  await frames();
  const blocked = await ev(`document.querySelector('${q('gantt-editor-save')}').disabled`);
  await setValue(`${q('gantt-editor-assignment')} input`, '0.5', 'input');
  await frames();
  await ev(`document.querySelector('${q('gantt-editor-resources')}').scrollIntoView({ block: 'center' }); true`);
  await shot('resources-editor');
  await click(q('gantt-editor-save'));
  await frames();
  const crewed = await used();
  await ev(`document.querySelectorAll('${q('gantt-resources-item')}')[0].click(); true`);
  await frames();
  await click(q('gantt-resources-delete'));
  await frames();
  const crewUse = await panel('gantt-resources-panel');
  await shot('resources-delete');
  await click(q('gantt-resources-delete-confirm'));
  await frames();
  const crewGone = await used();
  await click(q('gantt-undo'));
  await frames();
  const crewBack = await used();
  check(
    'G18 availability by date, a crew and half a unit from the editor, and deleting a resource in one step',
    enough === 0 && stillChosen === 'R2' && blocked === true && crewed.steps[2] === 'R1x0.5/R1' && /1 tarea lo usa/.test(crewUse) &&
      crewGone.resources.length === 1 && crewGone.steps[2] === '/' && JSON.stringify(crewBack) === JSON.stringify(crewed),
    { enough, stillChosen, blocked, crewed, crewUse, crewGone }
  );
  // Histogram and levelling: two tasks need the only crane, and one more crew is needed than there is.
  await ev(`(async () => {
    const step = (id, start, days, assignments, more = {}) => ({ id, name: 'Task ' + id, phase: 'P', task_type: 'CONSTRUCT', ifc_guids: [], start_date: start,
      end_date: start, duration_days: days, depends_on: [], lag_days: 0, links: [], assignments, ...more });
    const crane = { resource_id: 'G', units: 1 };
    (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.setSchedule({ version: '1.0', project_name: 'Load', start_date: '2026-01-05',
      calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5] },
      resources: [{ id: 'G', name: 'Grúa', kind: 'machine', units: 1 }, { id: 'C', name: 'Cuadrilla', kind: 'crew', units: 2, availability: [{ from_date: '2026-01-19', units: 3 }] }],
      steps: [step('A', '2026-01-05', 5, [crane, { resource_id: 'C', units: 1 }]), step('B', '2026-01-07', 5, [crane, { resource_id: 'C', units: 1.5 }], { deadline: '2026-01-14' }),
        step('D', '2026-01-05', 4, [{ resource_id: 'C', units: 1 }], { depends_on: ['A'], links: [{ pred_id: 'A', type: 'FS', lag_days: 0 }] }),
        step('E', '2026-01-21', 3, [{ resource_id: 'C', units: 4 }]), step('Z', '2026-01-05', 10, [], { depends_on: ['D'], links: [{ pred_id: 'D', type: 'FS', lag_days: 0 }] })] });
    return true; })()`);
  await frames();
  await ev(`document.querySelector('${q('gantt-leveling')}[aria-checked=true], ${q('gantt-resources')}[aria-checked=true]')?.click(); true`);
  await click(q('gantt-load'));
  await waitFor(`!!document.querySelector('${q('gantt-histogram-overload-bar')}')`, 5000);
  // The excess is on days 7 to 9: its bar must lie under those days, also after scrolling.
  const aligned = () => ev(`(() => { const x = (el) => el.getBoundingClientRect();
    const over = x(document.querySelector('${q('gantt-histogram-overload-bar')} rect')), b = x(document.querySelector('${q('gantt-bar')}[data-step-id="B"]')), a = x(document.querySelector('${q('gantt-bar')}[data-step-id="A"]'));
    return [Math.round(over.left - b.left), Math.round(over.right - a.right)]; })()`);
  // Closing the panel may have cut the scroll short; the page hears of it with the next frame.
  await frames();
  const atFirst = await aligned();
  await ev(`(() => { const s = document.querySelector('${q('gantt-timeline')}').firstElementChild; s.scrollLeft += 60; return true; })()`);
  await frames();
  const scrolled = await aligned();
  await shot('histogram');
  await ev(`document.querySelector('${q('gantt-histogram-overload-bar')}').dispatchEvent(new MouseEvent('click', { bubbles: true })); true`);
  await frames();
  const causes = await ev(`[...document.querySelectorAll('${q('gantt-row')}[aria-selected=true]')].map((r) => r.dataset.stepId).join()`);
  const under = (d) => d.every((n) => Math.abs(n) <= 2);
  check('G19 the histogram lies under its days, also after scrolling, and an excess selects its tasks',
    under(atFirst) && under(scrolled) && causes === 'A,B', { atFirst, scrolled, causes });

  const levelled = () => ev(`(async () => (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule.steps.map((s) => s.start_date + (s.leveling ? '*' : '')).join())()`);
  const applyState = () => ev(`(() => { const b = document.querySelector('${q('gantt-leveling-apply')}'); return [b.disabled, b.textContent.trim()].join(); })()`);
  const startDates = await levelled();
  await click(q('gantt-leveling'));
  await waitFor(`!!document.querySelector('${q('gantt-leveling-panel')}')`, 5000);
  const inFloat = await applyState();
  await click(q('gantt-leveling-allow-delay'));
  await frames();
  const canApply = await applyState();
  const worse = await panel('gantt-leveling-worse');
  await shot('leveling');
  await click(q('gantt-leveling-apply'));
  await frames();
  const delayed = await levelled();
  const done = await applyState();
  await click(q('gantt-undo'));
  await frames();
  const afterUndo = await levelled();
  await click(q('gantt-redo'));
  await frames();
  await click(q('gantt-leveling-clear'));
  await frames();
  const cleared = await levelled();
  check('G20 levelling: a warning of what gets worse, applied and undone in one step, and removed',
    inFloat === 'true,Aplicar nivelación' && canApply === 'false,Aplicar nivelación' && /5,5 → 6/.test(worse ?? '') &&
      delayed === '2026-01-05,2026-01-16*,2026-01-12,2026-01-21,2026-01-16' && done === 'true,Nivelación aplicada' && afterUndo === startDates && cleared === startDates,
    { startDates, inFloat, canApply, worse, delayed, done, afterUndo, cleared });

  // A resource taken out of the levelling stays out; the histogram gives way to the time-location chart and back.
  await ev(`[...document.querySelectorAll('${q('gantt-leveling-panel')} button[aria-pressed]')][0].click(); true`);
  await frames();
  const chips = await ev(`[...document.querySelectorAll('${q('gantt-leveling-panel')} button[aria-pressed]')].map((b) => b.textContent + ':' + b.getAttribute('aria-pressed')).join()`);
  const isOpen = () => ev(`[!!document.querySelector('${q('gantt-resource-histogram')}'), document.querySelector('${q('gantt-load')}').getAttribute('aria-checked')].join()`);
  await click(q('gantt-time-location'));
  await frames();
  const hidden = await isOpen();
  await click(q('gantt-load'));
  await frames();
  const back = await isOpen();
  check('G21 choosing what to level, and the histogram instead of the time-location chart',
    chips === 'Grúa:false,Cuadrilla:true' && hidden === 'false,false' && back === 'true,true', { chips, hidden, back });

  // Without tasks the plan keeps its calendars, resources and baseline, for new and for pasted tasks.
  await ev(`(async () => {
    const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const t = { id: 'T1', name: 'Old', phase: 'P', kind: 'construct', ifc_guids: [], start_date: '2026-01-05', end_date: '2026-01-10', duration_days: 5,
      depends_on: [], lag_days: 0, links: [], calendar_id: 'C1', assignments: [{ resource_id: 'R1', units: 1 }] };
    const dates = { start_date: '2026-01-05', end_date: '2026-01-10', duration_days: 5 };
    s.setSchedule({ version: '1.0', project_name: 'Empty', start_date: '2026-01-05', calendars: [{ id: 'C1', name: 'Six days', mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] }],
      resources: [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }], baseline: { steps: { T1: dates, T2: dates } }, steps: [t] });
    return true; })()`);
  await frames();
  const clip = await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const { tasksToClipboard } = await import('/src/ui/components/gantt/ganttBulk.ts');
    const plan = s.getState().schedule; const { tasks } = tasksToClipboard(plan.steps, new Set(['T1']), plan); s.batchUpdateSteps([]); return tasks; })()`);
  await waitFor(`!!document.querySelector('${q('gantt-empty')}')`, 5000);
  const whole = () => ev(`(async () => (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule.steps
    .map((s) => [s.id, s.calendar_id ?? '', (s.assignments ?? []).map((a) => a.resource_id).join('+')].join('/')).join())()`);
  await ev(`(() => { const data = new DataTransfer(); data.setData('application/x-gubim-gantt-tasks', ${JSON.stringify(clip)});
    document.querySelector('${q('gantt-workspace')}').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); return true; })()`);
  await frames();
  const pasted = await whole();
  await ev(`(async () => { (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.batchUpdateSteps([]); return true; })()`);
  await waitFor(`!!document.querySelector('${q('gantt-empty')}')`, 5000);
  await click(q('gantt-new-step'));
  await waitFor(`!!document.querySelector('${q('gantt-task-editor')}')`, 5000);
  const offered = await ev(`[!!document.querySelector('${q('gantt-editor-calendar')}'), !!document.querySelector('${q('gantt-editor-resources')}')].join()`);
  await setValue(q('gantt-editor-name'), 'Brand new', 'input');
  await frames();
  await click(q('gantt-editor-save'));
  await frames();
  const created = await whole();
  check('G22 a plan left without tasks offers its calendars and resources, and gives no id of its baseline again',
    pasted === 'T3/C1/R1' && offered === 'true,true' && /^T3\//.test(created), { pasted, offered, created });

  {
    // Labels, lists and filters keep saying what the planner does when the plan changes under them.
    await ev(`(async () => {
      const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
      const step = (id, start, days, over) => ({ id, name: 'Task ' + id, phase: 'P', kind: 'construct', ifc_guids: [], start_date: start, end_date: start, duration_days: days, depends_on: [], lag_days: 0, links: [], ...over });
      const use = { assignments: [{ resource_id: 'R2', units: 1 }] };
      s.setSchedule({ version: '1.0', project_name: 'Labels', start_date: '2026-01-05', calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5] }, calendars: [{ id: 'C1', name: 'Six days', mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] }],
        resources: [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }, { id: 'R2', name: 'Crane', kind: 'machine', units: 1 }],
        steps: [step('A', '2026-01-05', 5, use), step('B', '2026-01-05', 5, use), step('M', '2026-01-20', 0)] });
      return true; })()`);
    await frames();
    const barDates = [await dates('A'), await dates('M')];
    await ev(`document.querySelector('${q('gantt-leveling-panel')}') ? true : (document.querySelector('${q('gantt-leveling')}').click(), true)`);
    await waitFor(`!!document.querySelector('${q('gantt-leveling-panel')}')`, 5000);
    const levelFinish = isoIn(await ev(`document.querySelector('${q('gantt-leveling-panel')}').textContent`))[0];
    await click(q('gantt-tracking-btn'));
    const trackFinish = isoIn(await ev(`document.querySelector('${q('gantt-tracking-summary')}').textContent`))[0];
    await click(q('gantt-tracking-btn'));
    check('G23 a bar says its last day, and levelling the same finish as tracking when the end is a milestone',
      barDates.join() === '2026-01-05,2026-01-09,2026-01-20,2026-01-20' && levelFinish === '2026-01-20' && trackFinish === levelFinish,
      { barDates, levelFinish, trackFinish });

    await ev(`document.querySelector('${q('gantt-resource-histogram')}') ? true : (document.querySelector('${q('gantt-load')}').click(), true)`);
    await waitFor(`!!document.querySelector('${q('gantt-histogram-resource-select')}')`, 5000);
    await setValue(q('gantt-histogram-resource-select'), 'R2');
    await click(q('gantt-resources'));
    await waitFor(`document.querySelectorAll('${q('gantt-resources-item')}').length === 2`, 5000);
    await ev(`document.querySelectorAll('${q('gantt-resources-item')}')[1].click(); true`);
    await frames();
    await setValue(q('gantt-resources-units'), '1.5');
    await frames();
    const named = () => ev(`document.querySelector('${q('gantt-histogram-resource-select')}').value`);
    const drawn = [await named()];
    // The detached window gets new objects with every message, as here.
    for (const units of [2, 1.5]) {
      await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
        s.setResources(s.getState().schedule.resources.map((r) => ({ ...r, units: ${units} }))); return true; })()`);
      await frames();
      drawn.push(await named());
    }
    await setValue(q('gantt-resources-change-date'), '2026-02-02', 'input');
    await setValue(q('gantt-resources-change-units'), '7', 'input');
    // The same resource keeps what is being written when its units change.
    await setValue(q('gantt-resources-units'), '1');
    await frames();
    const written = () => ev(`['gantt-resources-change-date', 'gantt-resources-change-units'].map((id) => document.querySelector('[data-testid=' + id + ']').value).join()`);
    const kept = await written();
    await ev(`document.querySelectorAll('${q('gantt-resources-item')}')[0].click(); true`);
    await frames();
    const other = await written();
    check('G24 the histogram names the resource it draws, and a half-written change stays with its resource',
      drawn.join() === 'R2,R2,R2' && kept === '2026-02-02,7' && other === ',', { drawn, kept, other });

    await mouse(row('A'));
    await mouse(row('B'), { modifiers: 2 });
    const bulk = () => ev(`(() => { const f = document.querySelector('${q('gantt-bulk-field')}'), v = document.querySelector('${q('gantt-bulk-value')}'); return [f.value, v.tagName].join(); })()`);
    const store = (code) => ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts'); ${code}; return true; })()`);
    await setValue(q('gantt-bulk-field'), 'calendar');
    await frames();
    const bulkBefore = await bulk();
    await store('s.setCalendars([])');
    await frames();
    const bulkAfter = await bulk();
    await store('s.undo()');
    await frames();
    const bulkBack = await bulk();
    await click(q('gantt-filter-overloaded'));
    await frames();
    const rows = () => ev(`document.querySelectorAll('${q('gantt-row')}').length`);
    const short = await rows();
    await store('s.setResources([])');
    await frames();
    const noResources = [await rows(), await ev(`!!document.querySelector('${q('gantt-filter-count')}')`)].join();
    // Resources that come back do not bring back a filter that nobody could see.
    await store('s.undo()');
    await frames();
    const resourcesBack = [await rows(), await ev(`document.querySelector('${q('gantt-filter-overloaded')}').checked`)].join();
    check('G25 without calendars or resources, what asked for them gives way',
      bulkBefore === 'calendar,SELECT' && bulkAfter === 'duration,INPUT' && bulkBack === bulkBefore && short === 2 && noResources === '3,false' && resourcesBack === '3,false',
      { bulkBefore, bulkAfter, bulkBack, short, noResources, resourcesBack });
  }
  // Levelling past a mandatory task that waits: the panel names both.
  {
    await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
      const step = (id, start, days, preds, over) => ({ id, name: 'Task ' + id, phase: 'P', kind: 'construct', ifc_guids: [], start_date: start, end_date: start, duration_days: days, depends_on: [], lag_days: 0,
        links: preds.map((pred_id) => ({ pred_id, type: 'FS', lag_days: 0 })), ...over });
      const use = { assignments: [{ resource_id: 'R1', units: 1 }] };
      s.setSchedule({ version: '1.0', project_name: 'Mandatory', start_date: '2026-03-02', calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5] }, resources: [{ id: 'R1', name: 'Crew', kind: 'crew', units: 1 }],
        steps: [step('Busy', '2026-03-02', 5, [], use), step('Wall', '2026-03-02', 3, [], use), step('Pour', '2026-03-05', 2, ['Wall'], { constraint: { type: 'MSO', date: '2026-03-05' } })] });
      return true; })()`);
    await frames();
    await ev(`document.querySelector('${q('gantt-leveling-panel')}') ? true : (document.querySelector('${q('gantt-leveling')}').click(), true)`);
    await waitFor(`!!document.querySelector('${q('gantt-leveling-allow-delay')}')`, 5000);
    await ev(`(() => { const box = document.querySelector('${q('gantt-leveling-allow-delay')}'); if (!box.checked) box.click(); return true; })()`);
    await waitFor(`!!document.querySelector('${q('gantt-leveling-missed-section')} [role=listitem]')`, 5000);
    const missed = await ev(`document.querySelector('${q('gantt-leveling-missed-section')} [role=listitem]').textContent`);
    await shot('mandatory');
    check('G27 levelling warns when a mandatory task no longer waits for the one before it',
      missed.includes('Task Wall') && missed.includes('Task Pour') && isoIn(missed).includes('2026-03-12'), { missed });
  }
  // What the table, the bars and the panels say must be true, and nothing may stay hidden.
  {
    const store = (code) => ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts'); ${code}; return true; })()`);
    await ev(`document.querySelector('${q('gantt-leveling-panel')}') ? (document.querySelector('${q('gantt-leveling')}').click(), true) : true`);
    await ev(`document.querySelector('${q('gantt-resource-histogram')}') ? (document.querySelector('${q('gantt-load')}').click(), true) : true`);
    await store(`const step = (id, start, days, over) => ({ id, name: 'Task ' + id, phase: over?.phase ?? 'P', kind: 'construct', ifc_guids: [], start_date: start, end_date: start, duration_days: days, depends_on: [], lag_days: 0, links: [], ...over });
      s.setSchedule({ version: '1.0', project_name: 'Honest', start_date: '2026-01-05', status_date: '2026-01-14',
        resources: [{ id: 'R1', name: 'Fine', kind: 'crew', units: 1 }, { id: 'R2', name: 'Short', kind: 'crew', units: 1 }],
        steps: [step('A', '2026-01-05', 5, { percent_complete: 100, actual_start: '2026-01-05', actual_finish: '2026-01-09' }), step('B', '2026-01-12', 5, { percent_complete: 40, actual_start: '2026-01-12' }),
          step('C', '2026-01-12', 4, { phase: 'Q' }), step('D', '2026-01-19', 6, { phase: 'Q', assignments: [{ resource_id: 'R1', units: 1 }] }), step('E', '2026-09-01', 5, { phase: 'Q', assignments: [{ resource_id: 'R2', units: 2 }] })] });
      s.setActiveDate('2026-12-01'); s.setActiveDate('2026-01-20')`);
    await frames();
    const field = (id, column) => `${row(id, column)} input`;
    const focused = () => ev(`(() => { const e = document.activeElement; return [e.closest('[data-step-id]')?.dataset.stepId, e.closest('[data-column]')?.dataset.column].join(); })()`);
    const planned = () => ev(`(async () => (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().schedule.steps.map((x) => [x.start_date, x.duration_days, x.percent_complete ?? 0].join('/')).join())()`);
    const focus = (selector) => ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select(); return true; })()`);
    const type = (text) => cdp.send('Input.insertText', { text });

    const before = await planned();
    const walked = [];
    await focus(field('C', 'duration'));
    for (const [name, code] of [['ArrowDown', 40], ['ArrowUp', 38], ['ArrowUp', 38]]) {
      await key(name, code);
      walked.push(await focused());
    }
    await focus(field('C', 'percent'));
    await key('ArrowUp', 38);
    walked.push(await focused());
    await focus(field('C', 'start'));
    await key('ArrowDown', 40);
    walked.push(await focused());
    const afterKeys = await planned();
    await focus(field('D', 'duration'));
    await type('9');
    await key('Escape', 27);
    const afterEscape = await planned();
    await focus(field('D', 'duration'));
    await type('9');
    await key('ArrowDown', 40);
    const typed = (await planned()).split(',')[3];
    await store(`s.undo()`);
    // The first part of the date field is the day (or the month): one digit is already a date.
    await focus(field('D', 'start'));
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '2', code: 'Digit2', windowsVirtualKeyCode: 50, text: '2' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '2', code: 'Digit2', windowsVirtualKeyCode: 50 });
    const half = [await ev(`document.activeElement.value`), await planned()];
    await key('Escape', 27);
    const dateEscape = await planned();
    await focus(field('D', 'start'));
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '2', code: 'Digit2', windowsVirtualKeyCode: 50, text: '2' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '2', code: 'Digit2', windowsVirtualKeyCode: 50 });
    await key('Enter', 13);
    const dateTyped = (await planned()).split(',')[3];
    await store(`s.undo()`);
    await frames();
    check('G28 the arrows move through the table and never change the plan, and Escape leaves no half-written value',
      walked.join(' ') === 'D,duration C,duration B,duration B,percent D,start' && afterKeys === before && afterEscape === before && typed === '2026-01-19/9/0' &&
        half[0] !== '2026-01-19' && half[1] === before && dateEscape === before && !dateTyped.startsWith('2026-01-19') && (await planned()) === before,
      { walked, before, afterKeys, afterEscape, typed, half, dateEscape, dateTyped });

    const looks = () => ev(`['A', 'B', 'C', 'D'].map((id) => document.querySelector('${q('gantt-bar')}[data-step-id="' + id + '"]')?.dataset.state).join()`);
    const states = await looks();
    const legend = await ev(`document.querySelector('${q('gantt-legend')}').textContent`);
    const aria = await ev(`document.querySelector('${q('gantt-bar')}[data-step-id="C"] [role=button]').getAttribute('aria-label')`);
    await shot('progress');
    const shownDates = await ev(`[...document.querySelectorAll('${q('gantt-start-text')}')].slice(0, 2).map((e) => e.textContent).join()`);
    const cells = await ev(`document.querySelector('${q('gantt-timeline')} [role=table]').textContent`);
    await ev(`document.querySelector('${q('gantt-legend')}').closest('body').querySelector('[data-testid="gantt-play"]')?.click(); true`);
    await frames();
    const playing = await looks();
    await ev(`document.querySelector('[data-testid="gantt-play"]')?.click(); true`);
    await frames();
    check('G29 the bars show the real progress, and the 3D date only while the simulation plays; dates have one format',
      states === 'done,active,overdue,pending' && /Atrasada/.test(legend) && /Atrasada/.test(aria) && playing.startsWith('completed,completed,completed,active') &&
        (await looks()) === states && shownDates === '05 ene 2026,12 ene 2026' && !/\d{4}-\d\d-\d\d/.test(cells),
      { states, legend, aria, playing, shownDates });

    // Without a choice the histogram opens on the resource in trouble, and showing its tasks scrolls to them.
    await store(`s.setActiveDate('2026-01-05')`);
    await frames();
    await click(q('gantt-load'));
    await waitFor(`!!document.querySelector('${q('gantt-histogram-select-overloaded')}')`, 5000);
    const opened = await ev(`document.querySelector('${q('gantt-histogram-resource-select')}').value`);
    const inView = () => ev(`(() => { const b = document.querySelector('${q('gantt-bar')}[data-step-id="E"]').getBoundingClientRect(), c = document.querySelector('${q('gantt-timeline')}').firstElementChild.getBoundingClientRect(),
      t = document.querySelector('${q('gantt-timeline')} [role=table]').getBoundingClientRect(); return b.left >= t.right && b.right <= c.right; })()`);
    const hidden = await inView();
    await click(q('gantt-histogram-select-overloaded'));
    await frames(6);
    const seen = await inView();
    await click(q('gantt-load'));
    check('G30 the histogram opens on the overloaded resource, and a task chosen outside the table brings its bar into view',
      opened === 'R2' && !hidden && seen, { opened, hidden, seen });

    // A long plan with several findings: every card keeps its height and the panel scrolls.
    await store(`s.setSchedule({ version: '1.0', project_name: 'Cards', start_date: '2026-01-05', status_date: '2026-03-01', steps: Array.from({ length: 204 }, (_, i) => ({ id: 'K' + i, name: 'Task ' + i, phase: 'P',
      kind: 'construct', ifc_guids: [], start_date: '2026-01-05', end_date: '2026-01-06', duration_days: 30 - (i % 7), depends_on: [], lag_days: 0, links: (i === 203 ? Array.from({ length: 29 }, (_, n) => n * 7 + 6).filter((n) => n < 203) : i % 7 ? [i - 1] : []).map((n) => ({ pred_id: 'K' + n, type: 'FS', lag_days: 0 })) })) })`);
    const cut = {};
    for (const [button, panel] of [['gantt-quality', 'gantt-quality-panel'], ['gantt-paths', 'gantt-paths-panel']]) {
      await click(q(button));
      await waitFor(`!!document.querySelector('${q(panel)} section')`, 5000);
      await frames();
      cut[button] = await ev(`(() => { const cards = [...document.querySelectorAll('${q(panel)} section')]; const body = cards[0].parentElement;
        return { cards: cards.length, cut: cards.filter((c) => c.scrollHeight > c.clientHeight + 1).length, scrolls: body.scrollHeight > body.clientHeight, drawn: document.querySelectorAll('${q(panel)} [role=listitem]').length }; })()`);
      await shot(button.slice(6));
      await click(q(button));
    }
    const widths = [];
    const width = () => ev(`document.querySelector('${q('gantt-timeline')} [role=table]').offsetWidth`);
    widths.push(await width());
    const size = (w) => cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: false });
    const full = await ev(`innerWidth`);
    await size(700);
    await frames(6);
    widths.push(await width());
    await size(full);
    await frames(6);
    widths.push(await width());
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await frames(6);
    check('G31 long panels scroll instead of cutting their cards, and the table recovers its width',
      Object.values(cut).every((c) => c.cards > 1 && c.cut === 0 && c.scrolls) && cut['gantt-quality'].drawn < 400 && widths[1] < widths[0] && widths[2] === widths[0],
      { cut, widths });
  }
  // The menus of the toolbar, and a file that comes in and goes out from the planner.
  {
    const shown = (id) => ev(`(() => { const e = document.querySelector('${q(id)}'); return !!e && e.getClientRects().length > 0; })()`);
    const focused = () => ev(`document.activeElement?.dataset.testid ?? ''`);
    const plan = () => ev(`(async () => { const s = (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState();
      return { names: s.schedule?.steps.map((x) => x.name).join() ?? '', preset: s.visualPreset, critical: s.showCriticalPath }; })()`);
    const enter = async () => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await frames(3);
    };
    const saved = async (end) => {
      for (let i = 0; i < 100; i++) {
        const name = readdirSync(downloads).find((f) => f.endsWith(end));
        if (name) return readFileSync(path.join(downloads, name), 'utf8');
        await sleep(100);
      }
      return '';
    };

    const before = await plan();
    await mouse(q('gantt-menu-plan'));
    const opened = [await shown('gantt-import'), await focused()];
    await key('ArrowDown', 40);
    const second = await focused();
    await key('End', 35);
    const last = await focused();
    await key('Delete', 46);
    await key('Escape', 27);
    const closed = [await shown('gantt-import'), await focused(), await shown('gantt-workspace')];
    await key('ArrowUp', 38);
    const fromBelow = await focused();
    await key('Tab', 9);
    const tabbed = await shown('gantt-import');
    await mouse(q('gantt-menu-analyse'));
    await mouse(q('gantt-critical'));
    const toggled = [(await plan()).critical !== before.critical, await ev(`document.querySelector('${q('gantt-critical')}').getAttribute('aria-checked')`), await shown('gantt-critical'), await focused()];
    await click(q('gantt-critical'));
    await mouse(q('gantt-menu-analyse'));
    await mouse(q('gantt-quality'));
    const quality = [await shown('gantt-quality-panel'), await ev(`document.querySelector('${q('gantt-menu-analyse')}').className !== document.querySelector('${q('gantt-menu-plan')}').className`)];
    await click(q('gantt-quality'));
    check('G32 the menus of the toolbar work with mouse and keys, and their keys never touch the plan',
      opened.join() === 'true,gantt-import' && second === 'gantt-export-xml' && last === 'gantt-clear' && closed.join() === 'false,gantt-menu-plan,true' &&
        fromBelow === 'gantt-clear' && !tabbed && toggled.join() === `true,${!before.critical},false,gantt-menu-analyse` && quality.join() === 'true,true' && (await plan()).names === before.names,
      { opened, second, last, closed, fromBelow, tabbed, toggled, quality });

    const taskXml = (uid, name, start, finish, extra = '') => `<Task><UID>${uid}</UID><Name>${name}</Name><OutlineLevel>1</OutlineLevel><Start>${start}T08:00:00</Start><Finish>${finish}T17:00:00</Finish><Duration>PT40H0M0S</Duration>${extra}</Task>`;
    const planPath = path.join(outDir, `gantt-project-${mode}.xml`);
    const badPath = path.join(outDir, `gantt-bad-${mode}.json`);
    writeFileSync(planPath, `<Project><Name>P</Name><StartDate>2026-01-05T08:00:00</StartDate><Tasks>${taskXml(1, 'Dig', '2026-01-05', '2026-01-09')}${taskXml(2, 'Pour', '2026-01-07', '2026-01-13', '<PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type></PredecessorLink>')}${taskXml(3, 'Off', '2026-01-05', '2026-01-09', '<Active>0</Active>')}</Tasks></Project>`);
    writeFileSync(badPath, '{');
    const workspace = q('gantt-workspace');
    const report = () => ev(`document.querySelector('${workspace} ${q('s4d-import-report')}')?.textContent ?? ''`);
    await setFile(q('gantt-import-file'), planPath);
    await waitFor(`/Pour/.test(document.querySelector('${workspace}').textContent) && !!document.querySelector('${workspace} ${q('s4d-import-report')}')`, 10000);
    const said = await report();
    await shot('import-report');
    await click(`${workspace} ${q('s4d-import-show-steps')}`);
    await frames();
    const moved = (await selected()).join();
    await mouse(q('gantt-menu-plan'));
    await mouse(q('gantt-export-csv'));
    const csv = await saved('.csv');
    await waitFor(`!!document.querySelector('${q('gantt-toast')}')?.textContent`, 5000);
    const toast = await ev(`document.querySelector('${q('gantt-toast')}').textContent`);
    const afterExport = await report();
    await setFile(q('gantt-import-file'), badPath);
    await waitFor(`!!document.querySelector('${workspace} ${q('s4d-import-report')} [role=alert]')`, 5000);
    const afterBad = (await plan()).names;
    await click(`${workspace} ${q('s4d-import-report-close')}`);
    await frames();
    check('G33 the planner imports a file and says what changed, and exports without losing the report',
      /gantt-project/.test(said) && /2 tareas/.test(said) && moved === 'T2' && /Pour/.test(csv) && /\.csv/.test(toast) && afterExport === said && afterBad === 'Dig,Pour' && (await report()) === '',
      { said, moved, toast, csv: csv.length, afterBad });

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    await frames(6);
    const tops = await ev(`(() => { const bar = document.querySelector('${q('gantt-menu-plan')}').closest('[class*=toolRow]');
      const all = [...bar.querySelectorAll('button, input')].filter((b) => b.getClientRects().length); const right = Math.max(...all.map((b) => b.getBoundingClientRect().right));
      return { rows: new Set([...bar.children].map((g) => Math.round(g.getBoundingClientRect().top / 12))).size, free: Math.round(bar.getBoundingClientRect().right - right) }; })()`);
    await shot('toolbar-1366');
    for (const menu of ['plan', 'analyse', 'resources', '3d']) {
      await mouse(q('gantt-menu-' + menu));
      await shot('menu-' + menu);
      await key('Escape', 27);
    }
    await mouse(q('gantt-menu-plan'));
    await mouse(q('gantt-print-btn'));
    const form = await ev(`(() => { const r = document.querySelector('${q('gantt-print-popover')}')?.getBoundingClientRect(); return r ? r.left >= 0 && r.right <= innerWidth : false; })()`);
    await shot('print-form');
    await key('Escape', 27);
    const formGone = [await shown('gantt-print-popover'), await focused()];
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await mouse(q('gantt-menu-plan'));
    await mouse(q('gantt-clear'));
    await waitFor(`!!document.querySelector('${q('gantt-empty-import')}')`, 5000);
    await shot('empty');
    await click(q('gantt-undo'));
    await frames();
    check('G34 the toolbar takes one row at 1366 px, and clearing the plan can be undone',
      tops.rows === 1 && tops.free >= 0 && form && formGone.join() === 'false,gantt-menu-plan' && (await plan()).names === 'Dig,Pour', { tops, form, formGone });
  }
  // The line under the chart says how the plan stands, and each part leads to its cause.
  {
    const line = () => ev(`[...document.querySelectorAll('${q('gantt-status-line')} button')].map((b) => b.dataset.testid.slice(13) + '=' + b.textContent)`);
    const open = (id) => ev(`!!document.querySelector('${q(id)}')`);
    await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
      const step = (id, start, days, over = {}) => ({ id, name: 'Task ' + id, phase: 'P', kind: 'construct', ifc_guids: [], start_date: start, end_date: start, duration_days: days, depends_on: [], lag_days: 0, links: [], ...over });
      const crane = [{ resource_id: 'G', units: 1 }], dates = (a, b, d) => ({ start_date: a, end_date: b, duration_days: d });
      s.setSchedule({ version: '1.0', project_name: 'Status', start_date: '2026-01-05', calendar: { mode: 'workdays', workdays: [1, 2, 3, 4, 5] },
        resources: [{ id: 'P', name: 'Pump', kind: 'machine', units: 1 }, { id: 'G', name: 'Crane', kind: 'machine', units: 1 }],
        steps: [step('A', '2026-01-05', 5, { assignments: crane }), step('B', '2026-01-08', 4, { assignments: crane }), step('C', '2026-05-04', 5)] }); return true; })()`);
    await frames(6);
    const plain = await line();
    await mouse(q('gantt-status-variance'));
    const noBaseline = [await open('gantt-tracking-popover'), await ev(`document.activeElement?.dataset.testid`)];
    await click(q('gantt-baseline-save'));
    await setValue(q('gantt-status-date'), '2026-01-08');
    await key('Escape', 27);
    await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
      s.batchUpdateSteps(s.getState().schedule.steps.map((x) => (x.id === 'C' ? { ...x, duration_days: 8 } : x))); return true; })()`);
    await frames(6);
    const full = await line();
    await shot('status-line');
    await mouse(q('gantt-status-finish'));
    const paths = await open('gantt-paths-panel');
    await mouse(q('gantt-status-variance'));
    const compare = [await open('gantt-compare-panel'), await open('gantt-paths-panel')];
    await mouse(q('gantt-status-variance'));
    await mouse(q('gantt-status-overload'));
    await frames(6);
    const histogram = await ev(`document.querySelector('${q('gantt-resource-histogram')}')?.textContent ?? ''`);
    await mouse(q('gantt-status-late'));
    const late = [(await selected()).sort().join('+'), await open('gantt-reschedule-late')];
    await shot('status-late');
    await click(q('gantt-reschedule-late'));
    await frames(6);
    const moved = await line();
    await key('Escape', 27);
    await click(q('gantt-load'));
    check('G35 the status line tells finish, delay, progress, late starts and overloads, and opens the cause of each',
      plain.length === 4 && plain[0] === 'finish=Fin: 08 may 2026' && /Sin línea base/.test(plain[1]) && plain[3] === 'overload=Crane: 2 días con exceso' &&
        noBaseline.join() === 'true,gantt-status-date' && full.length === 5 && /3 días de retraso/.test(full[1]) && /08 ene 2026: 0 % \(previsto \d+ %/.test(full[2]) && /2 tareas/.test(full[3]) &&
        paths && compare.join() === 'true,false' && /Crane/.test(histogram) && late.join() === 'A+B,true' && !moved.some((x) => x.startsWith('late')),
      { plain, noBaseline, full, paths, compare, late, moved });
  }
  // Writing a plan in the table without leaving the keyboard.
  {
    const store = (code) => ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts'); ${code}; return true; })()`);
    const tasks = () => ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
      return s.getState().schedule.steps.map((x) => [x.id, x.name, x.duration_days, x.links.map((l) => l.pred_id + l.type + l.lag_days).join('+'), x.percent_complete ?? 0, x.actual_start ?? '', x.actual_finish ?? ''].join('/')); })()`);
    const type = (text) => cdp.send('Input.insertText', { text });
    const focus = (selector) => ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select(); return true; })()`);
    const at = () => ev(`(() => { const e = document.activeElement; return [e.closest('[data-step-id]')?.dataset.stepId ?? e.dataset.testid, e.closest('[data-column]')?.dataset.column].join(); })()`);
    const digits = async (text) => {
      for (const d of text) {
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: d, code: 'Digit' + d, windowsVirtualKeyCode: 48 + Number(d), text: d });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: d, code: 'Digit' + d, windowsVirtualKeyCode: 48 + Number(d) });
      }
    };
    await store(`s.setSchedule({ version: '1.0', project_name: 'Typed', start_date: '2026-01-05', steps: [{ id: 'T1', name: 'Dig', phase: 'P', kind: 'construct', ifc_guids: [],
      start_date: '2026-01-05', end_date: '2026-01-05', duration_days: 1, depends_on: [], lag_days: 0, links: [] }] })`);
    for (const id of ['predecessors', 'actualStart', 'actualFinish']) {
      await click(q('gantt-columns-btn'));
      await click(q('gantt-column-' + id));
      await key('Escape', 27);
    }
    await frames();

    await focus(row('T1', 'name') + ' input');
    await key('Enter', 13);
    const toNew = await at();
    for (const name of ['Pour', 'Cure', 'Strip']) {
      await type(name);
      await key('Enter', 13);
    }
    const stays = await at();
    const added = await tasks();
    await shot('new-row');
    await focus(row('T1', 'duration') + ' input');
    const path = [];
    for (const days of ['4', '3', '2']) {
      await type(days);
      await key('Enter', 13);
      path.push(await at());
    }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 });
    path.push(await at());
    const lasting = (await tasks()).map((x) => x.split('/')[2]).join();
    check('G36 tasks are typed one after another, and Enter goes down the column',
      toNew === 'gantt-new-row,name' && stays === 'gantt-new-row,name' && added.join() === 'T1/Dig/1//0//,T2/Pour/1/T1FS0/0//,T3/Cure/1/T2FS0/0//,T4/Strip/1/T3FS0/0//' &&
        path.join(' ') === 'T2,duration T3,duration T4,duration T3,duration' && lasting === '4,3,2,1', { toNew, stays, added, path, lasting });

    const links = async () => (await tasks()).map((x) => x.split('/')[3]).join();
    const toast = () => ev(`document.querySelector('${q('gantt-toast')}').textContent`);
    await focus(row('T4', 'predecessors') + ' input');
    await type('1.1; 1.2cc+2');
    await key('Enter', 13);
    const typed = [await links(), await ev(`document.querySelector(${JSON.stringify(row('T4', 'predecessors') + ' input')}).value`), await at()];
    await focus(row('T1', 'predecessors') + ' input');
    await type('1.4');
    await key('Enter', 13);
    const refused = [await links(), await toast(), await ev(`document.querySelector(${JSON.stringify(row('T1', 'predecessors') + ' input')}).value`)];
    await mouse(row('T2', 'float'));
    await mouse(row('T4', 'float'), { modifiers: 8 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'F2', code: 'F2', windowsVirtualKeyCode: 113, modifiers: 2 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F2', code: 'F2', windowsVirtualKeyCode: 113, modifiers: 2 });
    await frames();
    const sequence = [await links(), await ev(`document.querySelector('${q('gantt-bulk-notice')}').textContent`)];
    await click(q('gantt-undo'));
    await click(q('gantt-bulk-link'));
    const byButton = await links();
    check('G37 predecessors are typed in the table, wrong ones are refused with a reason, and a selection is linked in sequence',
      typed[0] === ',T1FS0,T2FS0,T1FS0+T2SS2' && typed[1] === '1.1; 1.2SS+2' && typed[2] === 'T4,predecessors' && refused[0] === typed[0] && /ya depende/.test(refused[1]) && refused[2] === '' &&
        sequence[0] === ',T1FS0,T2FS0,T1FS0+T2SS2+T3FS0' && /1 vínculo añadido/.test(sequence[1]) && byButton === sequence[0], { typed, refused, sequence, byButton });

    const field = async (id, column, text) => {
      await focus(row(id, column) + ' input');
      await digits(text);
      await key('Enter', 13);
      return (await tasks()).find((x) => x.startsWith(id)).split('/').slice(4).join();
    };
    // The order of day and month in the field is that of the browser: the same number does for both.
    const finished = await field('T1', 'actualFinish', '06062026');
    const reopened = await field('T1', 'actualStart', '07072026');
    const why = await toast();
    const started = await field('T2', 'actualStart', '08082026');
    await shot('table-edit');
    await focus(row('T2', 'actualStart') + ' input');
    await key('Delete', 46);
    const partial = await tasks();
    await key('Escape', 27);
    check('G38 actual dates are written in the table, with the progress that goes with them',
      finished === '100,2026-01-05,2026-06-06' && reopened === finished && /fin real/.test(why) && started === '0,2026-08-08,' && partial[1].endsWith('/0/2026-08-08/') && (await tasks())[1] === partial[1],
      { finished, reopened, why, started, partial });
    for (const id of ['predecessors', 'actualStart', 'actualFinish']) {
      await click(q('gantt-columns-btn'));
      await click(q('gantt-column-' + id));
      await key('Escape', 27);
    }
  }
  // The planner under the 3D model, with both in use.
  {
    const box = (selector) => ev(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })()`);
    const inside = () => ev(`document.activeElement.closest('${q('gantt-dock')}') !== null`);
    const canvas = 'canvas.bim-viewport';
    const behind = await ev(`document.querySelector('${q('workspace')}').inert`);
    await click(q('gantt-maximise'));
    await frames(6);
    const dock = await box(q('gantt-dock'));
    const view = await box(canvas);
    const window_ = await ev(`[innerWidth, innerHeight]`);
    await mouse(q('gantt-dock-resize'), { dy: -60 });
    const taller = await box(q('gantt-dock'));
    await ev(`document.querySelector('${q('gantt-dock-resize')}').focus()`);
    await key('ArrowDown', 40);
    const byKey = await box(q('gantt-dock'));
    await mouse(q('gantt-dock-resize'), { dy: -900 });
    const limit = await box(canvas);
    await mouse(q('gantt-dock-resize'), { dy: limit[3] });
    await shot('docked');

    // A task is selected in the planner, then the 3D view is clicked: Delete must not reach the task.
    const count = `document.querySelectorAll('${q('gantt-row')}').length`;
    await mouse(row('T2'));
    const before = [await inside(), await ev(count)];
    const places = `[...document.querySelectorAll('${q('gantt-columns-btn')}, ${q('gantt-status-line')}')].map((e) => Math.round(e.getBoundingClientRect().top)).join()`;
    const topBefore = await ev(places);
    const [cx, cy, cw, ch] = await box(canvas);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, x: cx + cw / 2, y: cy + ch / 2, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    }
    await frames();
    await key('Delete', 46);
    const after = [await inside(), await ev(count)];
    // The element clicked is offered to the task, without moving the table.
    await waitFor(`!!document.querySelector('${q('gantt-link-selected')}')`, 5000);
    const offered = await ev(`document.querySelector('${q('gantt-link-selected')}').textContent`);
    const topWith = await ev(places);
    await shot('docked-selection');
    await click(q('gantt-link-selected'));
    const linked = await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts'); return s.getState().schedule.steps.find((x) => x.id === 'T2').ifc_guids.length; })()`);
    await click('.tab-s4d');
    const top = await ev(`document.elementFromPoint(${cx + cw / 2}, ${cy + ch / 2}).className`);

    // Closed and opened again: the same place and height.
    const last = await box(q('gantt-dock'));
    await click(q('gantt-close'));
    const closed = await ev(`!document.querySelector('${q('gantt-dock')}')`);
    await click(q('s4d-detach-gantt-btn'));
    const again = await box(q('gantt-dock'));
    check('G39 the planner is docked under the 3D view, which stays in use, and keeps its height',
      behind === true && dock[0] === 0 && dock[2] === window_[0] && dock[1] + dock[3] === window_[1] && view[1] + view[3] <= dock[1] && view[3] > 100 &&
        taller[3] === dock[3] + 60 && byKey[3] === taller[3] - 24 && limit[3] >= 200 && before[0] && !after[0] && after[1] === before[1] && /Pour/.test(offered) && linked === 1 && topWith === topBefore && /bim-viewport/.test(top) &&
        closed && again.join() === last.join() && again[3] >= 220,
      { behind, dock, view, window_, taller, byKey, limit, before, after, offered, linked, topBefore, topWith, top, closed, last, again });

    // The browser blocks the other window: the planner stays, and says so.
    await click(q('gantt-detach'));
    const blocked = [await ev(`document.querySelector('${q('gantt-toast')}').textContent`), await ev(`!!document.querySelector('${q('gantt-dock')}')`),
      await ev(`JSON.parse(localStorage.getItem('gubim-gantt-place')).where`)];
    // Play in the planner, then in the 4D panel: one of them stops.
    const running = () => ev(`['gantt-play', 's4d-play-btn'].filter((id) => /paus/i.test(document.querySelector('[data-testid="' + id + '"]').getAttribute('aria-label')))`);
    await click(q('gantt-play'));
    await click(q('s4d-subtab-timeline'));
    await waitFor(`!!document.querySelector('${q('s4d-play-btn')}')`);
    await sleep(700);
    const one = await running();
    await click(q('s4d-play-btn'));
    await sleep(1500);
    const both = await running();
    await click(q('gantt-play'));
    await sleep(700);
    const back = await running();
    await click(q('gantt-play'));
    const none = await running();
    check('G40 a blocked window leaves the planner where it was, and the last play button pressed is the one that runs',
      /bloqueó/.test(blocked[0]) && blocked[1] && blocked[2] === 'docked' && one.join() === 'gantt-play' && both.join() === 's4d-play-btn' && back.join() === 'gantt-play' && none.length === 0, { blocked, one, both, back, none });
    await click(q('gantt-maximise'));
  }
  // The task list of the 4D panel, behind the planner: a long plan draws only what is near.
  {
    const store = (code) => ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts'); ${code}; return true; })()`);
    await click(q('s4d-subtab-timeline'));
    await store(`s.setSchedule({ version: '1.0', project_name: 'Long', start_date: '2026-01-05', steps: Array.from({ length: 600 }, (_, i) => ({ id: 'L' + i, name: 'Task ' + i, phase: 'P' + Math.floor(i / 20),
      kind: 'construct', ifc_guids: [], start_date: '2026-01-05', end_date: '2026-01-06', duration_days: 1, depends_on: [], lag_days: 0, links: [] })) })`);
    await frames();
    const list = () => ev(`(() => { const all = [...document.querySelectorAll('[data-s4d-step]')]; const first = all.find((e) => e.dataset.s4dStep === 'L0');
      return { drawn: all.length, kept: !!first && first === window.__row, name: first?.querySelector('.s4d-step-name').textContent, width: first?.querySelector('.s4d-gantt-bar').style.width, last: all.some((e) => e.dataset.s4dStep === 'L599') }; })()`);
    await ev(`window.__row = document.querySelector('[data-s4d-step="L0"]'); true`);
    const start = await list();
    await store(`s.upsertStep({ ...s.getState().schedule.steps.find((x) => x.id === 'L0'), name: 'Renamed', duration_days: 4 }); s.upsertStep({ ...s.getState().schedule.steps.find((x) => x.id === 'L1'), duration_days: 8 })`);
    await frames();
    const edited = await list();
    await ev(`(() => { const l = document.querySelector('.s4d-gantt-list'); l.scrollTop = l.scrollHeight; return true; })()`);
    await waitFor(`!!document.querySelector('[data-s4d-step="L599"]')`, 5000);
    await store(`s.removeStep('L599')`);
    await frames();
    const removed = await list();
    await store(`s.setSchedule(null)`);
    await frames();
    const empty = await list();
    check('G26 the task list of the panel follows the plan and draws again only what changes',
      start.drawn > 0 && start.drawn < 200 && edited.kept && edited.name === 'Renamed' && edited.width === '50%' && start.width === '100%' && !removed.last && empty.drawn === 0,
      { start, edited, removed, empty });
  }
} catch (err) {
  await shot('error').catch(() => {});
  check('HARNESS', false, String(err));
}
check('G0 console errors', errors.length === 0, errors);
// The browser may close before it answers: never wait on that reply for long.
await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(2000)]);
try { proc.kill(); } catch {}
const passed = results.filter((r) => r.ok).length;
console.log(`\n${mode}: ${passed}/${results.length} pass`);
process.exit(passed === results.length ? 0 : 1);
