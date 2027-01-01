// Browser E2E check for the BC3 budget panel: opening, tree, search, detail, planner tabs, session, bad files.
// Usage: node budget-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');
const IFC = path.join(FIXTURES, 'building-5d.ifc');
const expected = JSON.parse(readFileSync(path.join(FIXTURES, 'building-5d.expected.json'), 'utf8'));

// Saved by the viewer: those of another run would pass for them.
for (const name of ['building-5d.bc3', 'building-5d#certificacion001.bc3']) rmSync(path.resolve(outDir, name), { force: true });
const file = (name, text) => {
  const full = path.resolve(outDir, `budget-${mode}-${name}`);
  writeFileSync(full, text, 'latin1');
  return full;
};
const notBc3 = file('photo.bc3', 'not a budget');
// Its total is wrong, and an item does not add up.
const odd = file('odd.bc3', '~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||Odd|999|~D|R##|1#\\1\\1\\|~C|1#||Uno|0|~D|1#|A\\1\\9\\|~C|A|m|Zanja|2|~M|1#\\A|1\\1\\|9|\\x\\3\\2\\\\\\|');
// A big one: 60000 items.
const big = (() => {
  const out = ['~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||Grande|0|'];
  const chapters = [];
  for (let c = 0; c < 200; c++) {
    let items = '';
    for (let i = 0; i < 300; i++) {
      items += `${c}.${i}\\1\\2\\`;
      out.push(`~C|${c}.${i}|m2|Partida ${c}-${i}|3.5|~T|${c}.${i}|${'Texto de la partida. '.repeat(20)}|`);
    }
    out.push(`~C|c${c}#||Cap ${c}|0|~D|c${c}#|${items}|`);
    chapters.push(`c${c}#\\1\\1\\`);
  }
  return file('big.bc3', `${out.join('')}~D|R##|${chapters.join('')}|`);
})();

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9490 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-budget-${mode}`)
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
async function waitFor(expr, timeout = 30000) {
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
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;
const click = (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`);
const rows = () => ev(`[...document.querySelectorAll('${q('budget-row')}')].map((r) => r.dataset.itemId)`);
const setFile = async (selector, filePath) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
};
const shot = async (name) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `budget-${mode}-${name}.png`), Buffer.from(data, 'base64'));
};
/** `26048.91` as a Spanish text shows it. */
const euros = (value) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', useGrouping: true }).format(Number(value));
const nameOf = (id) => `${q('budget-row')}[data-item-id="${id}"] button[aria-pressed]`;

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);

  await click('.tab-s4d');
  await click(q('open-budget'));
  await waitFor(has('budget-empty'));
  await shot('empty');
  await setFile(q('bc3-file-input'), BC3);
  await waitFor(has('budget-totals'));
  const totals = await text('budget-totals');
  const shown = await rows();
  await shot('open');
  check(
    'B1 a BC3 file opens under the model with its chapters, items and totals',
    [expected.pem, expected.pec, expected.withVat].every((v) => totals.includes(euros(v))) && shown.length === 12 &&
      !(await ev(has('budget-disagrees'))),
    { totals, shown }
  );

  await click(nameOf('01/01.01'));
  await waitFor(has('budget-detail'));
  const lines = await ev(`document.querySelectorAll('${q('budget-line')}').length`);
  await shot('measurement');
  await click(q('budget-tab-breakdown'));
  const parts = await text('budget-detail');
  await shot('breakdown');
  await click(q('budget-tab-text'));
  const words = await text('budget-detail');
  check(
    'B2 an item shows its measurement, its breakdown and its text',
    lines === 6 && parts.includes('O01') && parts.includes(euros(86.88)) && words.includes('vertido y vibrado'),
    { lines, parts }
  );

  await ev(`(() => { const el = document.querySelector('${q('budget-search')}'); el.value = 'hormigon';
    el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const found = await rows();
  await ev(`(() => { const el = document.querySelector('${q('budget-search')}'); el.value = '';
    el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await click(`${q('budget-row')}[data-item-id="03"] button[aria-expanded]`);
  const closed = await rows();
  check(
    'B3 the search ignores accents, and a chapter closes',
    found.join() === '01,01/01.01,02,02/02.01' && closed.length === 10,
    { found, closed }
  );

  // To the planner and back: neither loses its place.
  await click(q('dock-view-plan'));
  await waitFor(`${has('gantt-workspace')} && !${has('budget-panel')}`);
  await ev(`document.querySelector('${q('gantt-workspace')}').dataset.mark = '1'; true`);
  await click(q('dock-view-budget'));
  await waitFor(has('budget-panel'));
  const hidden = await ev(`getComputedStyle(document.querySelector('${q('gantt-workspace')}')).visibility`);
  const kept = await ev(has('budget-detail'));
  await click(q('dock-view-plan'));
  const same = await ev(`document.querySelector('${q('gantt-workspace')}').dataset.mark === '1'`);
  await click(q('dock-view-budget'));
  check('B4 the tabs change between planner and budget and keep both', hidden === 'hidden' && same && kept, { hidden, same, kept });

  await click(q('budget-maximise'));
  await sleep(200);
  const covers = await ev(`(() => { const r = document.querySelector('${q('gantt-dock')}').getBoundingClientRect();
    return r.height > innerHeight - 80 && document.querySelector('${q('workspace')}').inert; })()`);
  await shot('maximised');
  await click(q('budget-maximise'));
  await click(q('budget-close'));
  await sleep(200);
  check('B5 the panel covers the model, comes back and closes', covers && !(await ev(has('gantt-dock'))) &&
    !(await ev(`document.querySelector('${q('workspace')}').inert`)), { covers });

  await sleep(500);
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await click('.tab-s4d');
  await click(q('open-budget'));
  await waitFor(has('budget-totals'));
  check('B6 the budget comes back in the next session', (await text('budget-pem')) === euros(expected.pem), {});

  // Dropped on the 3D view, with the panel closed.
  await click(q('budget-close'));
  await ev(`(() => { const data = new DataTransfer(); data.items.add(new File([${JSON.stringify(readFileSync(BC3, 'latin1'))}], 'dropped.bc3'));
    document.querySelector('canvas.bim-viewport').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data })); return true; })()`);
  await waitFor(`document.querySelector('${q('budget-panel')}')?.textContent.includes('dropped.bc3')`);
  check('B10 a BC3 file dropped on the 3D view opens the panel', (await text('budget-pem')) === euros(expected.pem), {});

  await setFile(q('budget-file'), notBc3);
  await waitFor(has('budget-error'));
  const message = await text('budget-error');
  const stays = await text('budget-pem');
  await setFile(q('budget-file'), odd);
  await waitFor(has('budget-disagrees'));
  const disagrees = await text('budget-disagrees');
  await click(q('budget-warnings-btn'));
  const warnings = await text('budget-warnings');
  await shot('warnings');
  check(
    'B7 a file that is not BC3 leaves the budget as it was, and one that contradicts itself says so',
    message.includes('photo.bc3') && stays === euros(expected.pem) && disagrees.includes('999,00') && disagrees.includes('12,00') &&
      /Las líneas no suman/.test(warnings),
    { message, disagrees, warnings }
  );

  // The page must go on drawing while the Worker reads.
  await ev(`window.__worst = 0; (() => { let last = performance.now(); const f = (now) => { window.__worst = Math.max(window.__worst, now - last); last = now; requestAnimationFrame(f); }; requestAnimationFrame(f); })(); true`);
  const from = Date.now();
  await setFile(q('budget-file'), big);
  await waitFor(`document.querySelectorAll('${q('budget-row')}').length > 0 && document.querySelector('${q('budget-pem')}')?.textContent.startsWith('420')`);
  const took = Date.now() - from;
  await click(`${q('budget-row')}[data-item-id="c0"] button[aria-expanded]`);
  await sleep(300);
  const drawn = (await rows()).length;
  const worst = await ev('Math.round(window.__worst)');
  await shot('big');
  check('B8 60000 items open without freezing the page, and only the visible rows are drawn', drawn < 400 && worst < 1500, { took, worst, drawn });

  // With the model: from the item to its elements, and from an element to its items.
  await setFile(q('budget-file'), BC3);
  await waitFor(`document.querySelector('${q('budget-panel')}').textContent.includes('building-5d.bc3')`);
  await setFile('input[type=file][accept=".ifc"]', IFC);
  await waitFor(`${has('budget-panel')} && document.querySelector('.tab-s4d') && document.body.textContent.includes('36 elem')`, 40000);
  const display = (expr) => ev(`(async () => { const { displayStore: d } = await import('/src/ui/stores/displayStore.ts'); const s = d.getState(); return ${expr}; })()`);
  await click(nameOf('01/01.01'));
  await waitFor(has('budget-frame'));
  await click(q('budget-frame'));
  await sleep(1200);
  await shot('item-3d');
  const painted = await display(`[s.colorOverrideMode, [...s.compareColorScheme.colorsByModel.values()].reduce((n, m) => n + m.size, 0)]`);
  const said = await text('budget-elements');
  await click(nameOf('04/04.02'));
  await waitFor(`!${has('budget-frame')}`);
  const unlinked = [await text('budget-elements'), await display('s.colorOverrideMode')];
  await click(nameOf('03'));
  await waitFor(`document.querySelector('${q('budget-elements')}')?.textContent.startsWith('8 ')`);
  await click(q('budget-isolate'));
  await sleep(900);
  await shot('isolated');
  const isolated = await display('!!s.displayRule.isolate');
  await ev(`import('/src/ui/stores/displayStore.ts').then(({ displayStore: d }) => { d.showAll(); return true; })`);
  await click(q('budget-close'));
  await sleep(200);
  check('B11 an item paints its elements, frames and isolates them, and closing the panel takes the colour away',
    painted.join() === 'budget-item,6' && said.startsWith('6 elementos') && unlinked[1] === null && /no dice/.test(unlinked[0]) && isolated &&
      (await display('s.colorOverrideMode')) === null,
    { painted, said, unlinked, isolated });

  const canvas = await ev(`(() => { const r = document.querySelector('canvas.bim-viewport').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  for (const [dx, dy] of [[0, 0], [0, 60], [-80, 30], [80, 30], [0, -60]]) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, x: canvas[0] + dx, y: canvas[1] + dy, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    }
    // A slow computer takes its time: a second press would choose another element.
    if (await waitFor(has('element-cost'), 5000).catch(() => false)) break;
  }
  const cost = await text('element-cost');
  await shot('element-cost');
  await click(`${q('element-cost-item')} button`);
  await waitFor(has('budget-detail'));
  const opened = await ev(`document.querySelector('${q('budget-detail')}').getAttribute('aria-label')`);
  check('B12 the selected element shows its items and cost, and opens them in the budget', /€/.test(cost ?? '') && cost.includes(opened), { cost, opened });

  // The plan: linked by itself, then an item by hand.
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const { parseScheduleJson } = await import('/src/domain/schedule4d/exchange.ts');
    s.setSchedule(parseScheduleJson(${JSON.stringify(readFileSync(path.join(FIXTURES, 'building-5d.plan.json'), 'utf8'))})); return true; })()`);
  await waitFor(`document.querySelector('${q('budget-autolink')}')?.disabled === false`);
  const beforeLink = [await text('budget-linked'), await text('budget-unlinked')];
  await click(q('budget-autolink'));
  await waitFor(has('budget-link-report'));
  const afterLink = [await text('budget-linked'), await text('budget-unlinked')];
  const report = await text('budget-link-report');
  await shot('linked');
  await click(q('budget-link-undo'));
  await sleep(200);
  const undone = await text('budget-linked');
  await click(q('budget-autolink'));
  await waitFor(has('budget-link-report'));
  check('B13 the budget links itself to the tasks, shows the money left and can be undone',
    beforeLink.join() === [0, expected.pem].map(euros).join() && afterLink.join() === [expected.linked, expected.unlinked].map(euros).join() &&
      /^7 partidas/.test(report) && undone === euros(0), { beforeLink, afterLink, report, undone });

  await click(q('budget-pending'));
  const pendingRows = await rows();
  await click(nameOf('04/04.02'));
  await click(q('budget-tab-tasks'));
  await ev(`(() => { const el = document.querySelector('${q('budget-task-choice')}'); el.value = 'T1'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await click(q('budget-task-add'));
  await waitFor(has('budget-task'));
  const complete = await text('budget-unlinked');
  await ev(`(() => { const el = document.querySelector('${q('budget-task')} input'); el.value = '25,5'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(200);
  const quarter = [await text('budget-task'), await text('budget-unlinked')];
  await shot('tasks');
  check('B14 an item gets a task by hand, whole or in part',
    pendingRows.join() === '04,04/04.02' && complete === euros(0) && quarter[0].includes(euros(306)) && quarter[1] === euros(894), { pendingRows, complete, quarter });

  // Cost in the planner: frozen by the baseline, earned with the progress, spent only when written.
  const setField = (selector, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value = '${value}';
    el.dispatchEvent(new Event('change', { bubbles: true })); el.blur(); return true; })()`);
  const plan = (expr) => ev(`import('/src/ui/stores/schedule4dStore.ts').then(({ schedule4dStore: s }) => { const p = s.getState().schedule; return ${expr}; })`);
  const cell = (id, column) => `[data-testid="gantt-row"][data-step-id="${id}"] [data-column="${column}"]`;
  const cellText = (id, column) => ev(`document.querySelector('${cell(id, column)}')?.textContent.trim() ?? null`);
  await click(q('dock-view-plan'));
  await waitFor(`!!document.querySelector('${cell('T1', 'cost')}')`);
  const allCost = await plan('p.steps.map((s) => s.end_date).sort().at(-1)');
  const goTo = (date) => ev(`import('/src/ui/stores/schedule4dStore.ts').then(({ schedule4dStore: s }) => { s.setActiveDate('${date}'); return true; })`);
  await goTo('2000-01-01');
  await sleep(150);
  const atStart = await text('gantt-status-cost');
  await goTo(allCost);
  await sleep(150);
  const atEnd = await text('gantt-status-cost');
  const inPanel = await text('s4d-cost');
  await shot('planner-cost');
  const linkedNow = Number(expected.linked) + 306;
  check('B15 the planner shows the cost of each task, and adds it up as the date advances',
    /€/.test(await cellText('T1', 'cost')) && atStart.includes(euros(0)) && atEnd.includes(euros(linkedNow)) && inPanel === euros(linkedNow),
    { cell: await cellText('T1', 'cost'), atStart, atEnd, inPanel });

  await click(q('gantt-tracking-btn'));
  await waitFor(has('gantt-baseline-save'));
  await click(q('gantt-baseline-save'));
  await waitFor(has('gantt-earned-value'));
  await setField(q('gantt-status-date'), await plan('p.steps.map((s) => s.end_date).sort().at(-1)'));
  await setField(`${cell('T1', 'percent')} input`, '50');
  await sleep(200);
  const noCpi = await text('gantt-tracking-popover');
  await click(q('gantt-tracking-btn'));
  await click(q('gantt-columns-btn'));
  await click(q('gantt-column-earned'));
  await click(q('gantt-column-actualCost'));
  await click(q('gantt-columns-btn'));
  await waitFor(`!!document.querySelector('${cell('T1', 'actualCost')} input')`);
  await setField(`${cell('T1', 'actualCost')} input`, 'mucho');
  const refused = await plan(`p.steps.find((s) => s.id === 'T1').actual_cost ?? null`);
  await setField(`${cell('T1', 'actualCost')} input`, '20.000,50');
  await sleep(200);
  const spent = await plan(`p.steps.find((s) => s.id === 'T1').actual_cost`);
  const frozen = await plan(`p.baseline.steps.T1.cost`);
  const earned = await cellText('T1', 'earned');
  const line = await text('gantt-status-indexes');
  await click(q('gantt-tracking-btn'));
  await waitFor(has('gantt-earned-value'));
  const ev1 = await text('gantt-tracking-popover');
  await ev(`document.querySelector('${q('gantt-earned-value')}').scrollIntoView({ block: 'start' }); true`);
  await shot('earned-value');
  await click(q('gantt-tracking-btn'));
  check('B16 earned value comes from the baseline, and the CPI only from costs written by hand',
    /Sin CPI/.test(noCpi) && refused === null && spent === 20000.5 && earned === euros(frozen / 2) &&
      line.includes('SPI') && line.includes('CPI') && ev1.includes(euros(20000.5)) && /1 de 1/.test(ev1),
    { noCpi, refused, spent, frozen, earned, line, ev1 });

  // The cost curve, under the bars of the planner.
  await click(q('gantt-menu-analyse'));
  await waitFor(has('gantt-cost-curve'));
  await click(q('gantt-cost-curve'));
  await waitFor(has('cost-curve-chart'));
  await sleep(200);
  const curveText = await text('cost-curve-chart');
  const drawnCurve = await ev(`document.querySelectorAll('${q('cost-curve-chart')} svg rect').length`);
  await shot('curve');
  // With the panel at its usual height, some tasks are still seen over the curve.
  const rowsLeft = await ev(`(() => {
    const top = document.querySelector('${q('cost-curve-chart')}').getBoundingClientRect().top;
    return [...document.querySelectorAll('[data-testid="gantt-timeline"] [role="row"]')].filter((r) => { if (r.querySelector('[role="columnheader"]')) return false; const b = r.getBoundingClientRect(); return b.height > 10 && b.height < 60 && b.bottom <= top + 1 && b.top > 0; }).length;
  })()`);
  check('B25 the curve leaves room for the tasks', rowsLeft > 0, { rowsLeft });
  // The months, with the keyboard.
  const month = () => ev(`[document.activeElement?.getAttribute('aria-label') ?? '', document.querySelector('${q('cost-curve-hover')}')?.textContent ?? '']`);
  await ev(`(() => { document.querySelector('${q('cost-curve-chart')} [data-month][tabindex="0"]').focus({ preventScroll: true }); return true; })()`);
  const months = [await month()];
  for (const key of ['ArrowRight', 'Home', 'End']) {
    await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }))`);
    months.push(await month());
  }
  const stops = await ev(`document.querySelectorAll('${q('cost-curve-chart')} [data-month][tabindex="0"]').length`);
  check('B23 the months of the curve are read with the keyboard', stops === 1 && months.every(([label, shown]) => /€/.test(label) && /€/.test(shown)) &&
    months[0][0] !== months[1][0] && months[2][0] === months[0][0] && months[3][0] !== months[0][0], { stops, months });
  check('B18 the planner draws the cost curve with the money of the budget, and the earned value',
    curveText.includes(euros(linkedNow)) && curveText.includes(euros(894)) && /Valor ganado/.test(curveText) && drawnCurve >= 2, { curveText, drawnCurve });

  // Colours, comparison and certifications in the budget.
  await click(q('dock-view-budget'));
  await waitFor(has('budget-colors'));
  const choose = (id, value) => ev(`(() => { const el = document.querySelector('${q(id)}'); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const legend = () => display('s.compareColorScheme?.legend.map((l) => [l.label, l.count]) ?? null');
  await choose('budget-colors', 'cost');
  await sleep(600);
  const costLegend = await legend();
  await shot('cost-colours');
  await click(q('budget-view-compare'));
  await waitFor(has('budget-compare-run'));
  await click(q('budget-compare-run'));
  await waitFor(has('quantity-compare-panel'));
  const compared = await text('quantity-compare-panel');
  await shot('compare');
  await click(q('quantity-compare-highlight-diffs'));
  await sleep(500);
  const marked = await legend();
  check('B19 cost colours every element, and the comparison tells the item that differs from the one with both faces',
    costLegend?.length > 1 && costLegend[0][0].includes('€') &&
      // The slab. The plaster is measured on both faces, and the model gives one.
      /1 difiere/.test(compared) && /1 con dos caras/.test(compared) && compared.includes(euros(129.8)) && marked?.length === 1 && marked[0][1] === 2,
    { costLegend, compared: compared.slice(0, 400), marked });

  await click(q('budget-view-certify'));
  await click(q('cert-add'));
  await waitFor(has('cert-propose-btn'));
  await click(q('cert-propose-btn'));
  await sleep(200);
  const proposed = await text('certification-summary');
  const field = (id) => `[data-testid="cert-quantity"][data-item-id="${id}"]`;
  const before04 = await ev(`document.querySelector('${field('04/04.02')}').value`);
  await ev(`(() => { window.__cell = document.querySelector('${field('04/04.02')}'); return true; })()`);
  await setField(field('04/04.02'), 'mucho');
  const refusedQty = await ev(`document.querySelector('${field('04/04.02')}').value`);
  await setField(field('04/04.02'), '0,5');
  await sleep(200);
  const typedCert = await text('certification-summary');
  const sameField = await ev(`window.__cell.isConnected`);
  // Back through more than one change, and the same again by hand.
  await click(q('cert-undo'));
  await sleep(100);
  const steppedBack = [await text('certification-summary')];
  await click(q('cert-undo'));
  await sleep(100);
  steppedBack.push(await text('certification-summary'));
  await click(q('cert-propose-btn'));
  await sleep(100);
  await setField(field('04/04.02'), '0,5');
  await sleep(200);
  const rowsSeen = await ev(`(() => { const area = document.querySelector('${q('certification-panel')} [data-lazy-scroll]'); return area.clientHeight / area.querySelector('[role=listitem]').offsetHeight; })()`);
  await click(q('cert-color-btn'));
  await sleep(500);
  const certLegend = await legend();
  await shot('certification');
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: path.resolve(outDir) });
  await click(q('cert-export-btn'));
  await waitFor(has('cert-notice'));
  const savedAs = path.resolve(outDir, 'building-5d#certificacion001.bc3');
  for (let i = 0; i < 50 && !existsSync(savedAs); i++) await sleep(100);
  await setFile(q('cert-file'), savedAs);
  await waitFor(`/n\\.º 2/.test(document.querySelector('${q('cert-notice')}')?.textContent ?? '')`);
  const backAgain = await text('certification-summary');
  const total = (summary) => /A origen: ([^(]*)/.exec(summary)?.[1].trim();
  check('B20 a certification takes the progress, is changed by hand, colours the model, and its BC3 comes back the same',
    /A origen: [1-9]/.test(proposed) && refusedQty === before04 && sameField && total(steppedBack[0]) === total(proposed) && /^0,00/.test(total(steppedBack[1])) && rowsSeen >= 4 && total(typedCert) !== total(proposed) &&
      total(backAgain) === total(typedCert) && certLegend?.length > 1,
    { proposed, typedCert, backAgain, certLegend, refusedQty, before04, sameField, steppedBack, rowsSeen });
  // From the quantities of the model to a BC3 file, and that file open as a budget.
  await click('.tab-qto');
  await click(q('qto-calculate-btn'));
  await waitFor(has('qto-export-bc3-btn'));
  await click(q('qto-export-bc3-btn'));
  await waitFor(has('bc3-export-dialog'));
  await sleep(300);
  await shot('qto-export');
  const dialog = await text('bc3-export-dialog');
  // Nothing of the viewer is drawn over it.
  const onTop = await ev(`(() => {
    const dialog = document.querySelector('${q('bc3-export-dialog')} [role=dialog]');
    const { left, top, width, height } = dialog.getBoundingClientRect();
    return [0.1, 0.3, 0.5, 0.7, 0.9].every((x) => [0.1, 0.3, 0.5, 0.6, 0.7, 0.9].every((y) =>
      dialog.contains(document.elementFromPoint(left + width * x, top + height * y))));
  })()`);
  await click(q('bc3-export-confirm-btn'));
  const qtoFile = path.resolve(outDir, 'building-5d.bc3');
  for (let i = 0; i < 50 && !existsSync(qtoFile); i++) await sleep(100);
  check('B22 the quantities of the model are saved as a BC3 file that names its elements',
    onTop && existsSync(qtoFile) && (readFileSync(qtoFile, 'latin1').match(/#[0-9A-Za-z_$]{22}/g) ?? []).length >= 30, { onTop, dialog: dialog?.slice(0, 500) });
  await sleep(900);
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await click('.tab-s4d');
  await click(q('open-budget'));
  await waitFor(has('budget-view-certify'));
  await click(q('budget-view-certify'));
  await waitFor(has('cert-choice'));
  const kept2 = await ev(`document.querySelectorAll('${q('cert-choice')} option').length`);
  check('B21 the certifications come back in the next session', kept2 === 2 && total(await text('certification-summary')) === total(typedCert), { kept2 });
  await click(q('budget-view-items'));

  // The planner in a window of its own has the money too.
  await click(q('dock-view-plan'));
  await waitFor(has('gantt-detach'));
  await ev(`(() => { const open = window.open.bind(window); window.open = (...args) => (window.__popup = open(...args)); return true; })()`);
  // Chrome opens a window only for what it takes as an action of the user.
  await cdp.send('Runtime.evaluate', { expression: `document.querySelector('${q('gantt-detach')}').click()`, userGesture: true });
  const inPopup = (expr) => `(() => { const doc = window.__popup?.document; return doc ? (${expr}) : null; })()`;
  const there = (id) => inPopup(`!!doc.querySelector('${q(id)}')`);
  const clickThere = (id) => ev(inPopup(`(doc.querySelector('${q(id)}').click(), true)`));
  await waitFor(there('gantt-menu-analyse'));
  await waitFor(inPopup(`!!doc.querySelector('${cell('T1', 'cost')}')`));
  const costThere = await ev(inPopup(`doc.querySelector('${cell('T1', 'cost')}').textContent`));
  await clickThere('gantt-menu-analyse');
  await waitFor(there('gantt-cost-curve'));
  await clickThere('gantt-cost-curve');
  await waitFor(there('cost-curve-chart'));
  const curveThere = await ev(inPopup(`doc.querySelector('${q('cost-curve-chart')}').textContent`));
  check('B24 the planner in its own window has the costs, the curve and the certifications', /€/.test(costThere) && curveThere.includes(euros(894)) && /Certificado/.test(curveThere), { costThere, curveThere });
  // It closes its own window, maybe before it answers.
  await clickThere('gantt-dock-btn').catch(() => {});
  await waitFor(has('gantt-dock'));

  // Without the budget the baseline keeps what it froze.
  await click(q('dock-view-budget'));
  await click(nameOf('01/01.01'));
  await sleep(100);
  await setFile(q('budget-file'), odd);
  await waitFor(has('budget-disagrees'));
  const offered = await text('budget-undo');
  await click(q('dock-view-plan'));
  await waitFor(`!!document.querySelector('${cell('T1', 'earned')}')`);
  await sleep(300);
  const after = [await plan('p.baseline.steps.T1.cost'), await cellText('T1', 'earned'), await cellText('T1', 'cost')];
  await shot('other-budget');
  check('B17 another budget does not change what the baseline froze', after[0] === frozen && after[1].startsWith(earned.slice(0, 5)) && after[2] === null && /certificaciones/.test(offered), { after, offered });

  await click(q('dock-view-budget'));
  // In a small window the bars would take all the room under the model.
  const inSmall = `(() => { const t = document.querySelector('${q('budget-table')}').getBoundingClientRect(); return { rows: Math.round(Math.min(t.bottom, innerHeight) - t.top), covers: document.querySelector('${q('workspace')}').inert }; })()`;
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const shrunk = await ev(inSmall);
  await click(q('budget-close'));
  await waitFor(`!${has('budget-panel')}`);
  await click('.tab-s4d');
  await click(q('open-budget'));
  await waitFor(has('budget-table'));
  await sleep(300);
  const overModel = await ev(inSmall);
  await shot('small');
  await click(q('budget-maximise'));
  await sleep(300);
  const underModel = await ev(inSmall);
  await click(q('budget-close'));
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await sleep(300);
  await click('.tab-s4d');
  await click(q('open-budget'));
  await waitFor(has('budget-table'));
  await sleep(300);
  const later = await ev(inSmall);
  check('B26 in a small window the budget goes over the model, and it is not kept for a big one', shrunk.covers && overModel.covers && overModel.rows > 200 && !underModel.covers && !later.covers, { shrunk, overModel, underModel, later });

  check('B9 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  await shot('failed').catch(() => {});
  check('HARNESS', false, { error: String(err), errors: errors.slice(0, 5) });
}
// The browser may close before it answers: never wait on that reply for long.
await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(2000)]);
try { proc.kill(); } catch {}
process.exit(results.every((r) => r.ok) ? 0 : 1);
