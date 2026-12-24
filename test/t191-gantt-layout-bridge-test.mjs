// Unit tests for the interactive Gantt chart (Track B): pure layout math in ganttLayout.ts, the
// host ↔ planner round trip over ganttBridge.ts, and the token/contrast rules of its stylesheet.
// Run: node --experimental-strip-types test/t191-gantt-layout-bridge-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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
          if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
      throw err;
    }
  }
});

const L = await import('../src/ui/components/gantt/ganttLayout.ts');
const { buildDetachedGanttUrl, createGanttBridgeTransport, createMemoryBroadcastHub, ganttChannelName } =
  await import('../src/domain/schedule4d/ganttBridge.ts');
const { normalizeStepLinks } = await import('../src/domain/schedule4d/types.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { contrastRatio, parseCssColor, parseCssTokens, resolveTokenValue } = await import(
  '../src/ui/styles/contrast.ts'
);

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    process.exitCode = 1;
    console.error(`FAIL ${name}`);
    console.error(err);
  }
}

const step = (id, start, days, extra = {}) => ({
  id,
  name: `Task ${id}`,
  phase: 'A',
  kind: 'construct',
  duration_days: days,
  start_date: start,
  end_date: L.addScheduleDays(start, days),
  depends_on: [],
  lag_days: 0,
  ifc_guids: [],
  ...extra
});
const scaleOf = (zoom, extra = {}) =>
  L.createGanttScale({ zoom, minDate: '2026-01-05', maxDate: '2026-04-20', viewportWidth: 900, ...extra });
const WORK = { mode: 'workdays', holidays: ['2026-01-06'] };

test('date ↔ px is exact at every zoom, and "fit" fills the viewport', () => {
  for (const zoom of L.GANTT_ZOOMS) {
    const scale = scaleOf(zoom);
    for (let i = 0; i < scale.days; i++) {
      const iso = L.isoFromDayNumber(scale.originDay + i);
      assert.equal(L.pxToDate(scale, L.dateToPx(scale, iso)), iso, `${zoom} start of ${iso}`);
      assert.equal(L.pxToDate(scale, L.dateCenterPx(scale, iso)), iso, `${zoom} middle of ${iso}`);
    }
    assert.ok(scale.width >= 900 - 1e-6, `${zoom} must fill the viewport`);
  }
  assert.ok(Math.abs(scaleOf('fit').width - 900) < 1e-6);
  const order = ['day', 'week', 'month', 'quarter'].map((z) => scaleOf(z).pxPerDay);
  assert.deepEqual(order, [...order].sort((a, b) => b - a));
});

test('the scale includes the inspection date, and px outside the chart clamp to its ends', () => {
  const scale = scaleOf('week', { include: ['2026-09-01', 'not-a-date'] });
  assert.ok(L.dateToPx(scale, '2026-09-01') < scale.width);
  assert.equal(L.pxToDate(scale, -500), L.isoFromDayNumber(scale.originDay));
  assert.equal(L.pxToDate(scale, 1e9), L.isoFromDayNumber(scale.originDay + scale.days - 1));
  assert.equal(L.pxToDeltaDays(scale, scale.pxPerDay * 2.4), 2);
  assert.ok(Object.is(L.pxToDeltaDays(scale, -1), 0), 'no negative zero');
});

test('calendar ticks tile both tiers without gaps, for es, gl and en', () => {
  const expected = { day: ['month', 'day'], week: ['month', 'week'], month: ['year', 'month'], quarter: ['year', 'quarter'] };
  for (const locale of ['es-ES', 'gl-ES', 'en-US']) {
    for (const [zoom, units] of Object.entries(expected)) {
      const scale = scaleOf(zoom);
      const ticks = L.buildTicks(scale, locale);
      assert.deepEqual([ticks.majorUnit, ticks.minorUnit], units);
      for (const tier of [ticks.major, ticks.minor]) {
        assert.equal(tier[0].x, 0);
        for (let i = 1; i < tier.length; i++) {
          assert.ok(Math.abs(tier[i].x - (tier[i - 1].x + tier[i - 1].width)) < 1e-6);
        }
        const last = tier[tier.length - 1];
        assert.ok(Math.abs(last.x + last.width - scale.width) < 1e-6);
      }
    }
  }
  const weeks = L.buildTicks(scaleOf('week'), 'en-US').minor.slice(1);
  assert.ok(weeks.every((t) => new Date(`${t.date}T00:00:00Z`).getUTCDay() === 1), 'weeks start on Monday');
  assert.ok(L.buildTicks(scaleOf('month'), 'en-US').minor.some((t) => t.label === 'Feb'));
});

test('a century-long schedule only builds the ticks of the visible window', () => {
  const scale = scaleOf('day', { maxDate: '2126-01-01' });
  const ticks = L.buildTicks(scale, 'en-US', 100_000, 101_000);
  assert.ok(ticks.minor.length <= 34, `got ${ticks.minor.length}`);
  assert.ok(ticks.minor[0].x <= 100_000 && ticks.minor.at(-1).x + 32 >= 101_000);
});

test('shading merges weekends, marks holidays, and follows custom working days', () => {
  const scale = scaleOf('day');
  const ranges = L.buildShading(scale, { mode: 'calendar', holidays: ['2026-01-06'] });
  const weekend = ranges.find((r) => r.date === '2026-01-10');
  assert.deepEqual([weekend.kind, weekend.width], ['weekend', 64]);
  const holiday = ranges.find((r) => r.kind === 'holiday');
  assert.deepEqual([holiday.date, holiday.width], ['2026-01-06', 32]);
  const sixDays = L.buildShading(scale, { mode: 'workdays', workdays: [1, 2, 3, 4, 5, 6] });
  assert.ok(sixDays.every((r) => r.width === 32 && new Date(`${r.date}T00:00:00Z`).getUTCDay() === 0));
  const quarter = L.buildShading(scaleOf('quarter'), { mode: 'calendar', holidays: ['2026-01-06'] });
  assert.deepEqual(quarter.map((r) => r.kind), ['holiday']);
});

test('working-day math skips weekends and holidays and ends when no day works', () => {
  // Mon 5 Jan; Tue 6 is a holiday.
  assert.equal(L.addScheduleDays('2026-01-05', 4, WORK), '2026-01-10');
  assert.equal(L.addScheduleDays('2026-01-05', 5, WORK), '2026-01-13');
  assert.equal(L.countScheduleDays('2026-01-05', '2026-01-13', WORK), 5);
  assert.equal(L.countScheduleDays('2026-01-13', '2026-01-05', WORK), -5);
  assert.equal(L.snapToWorkingDay('2026-01-10', WORK), '2026-01-12');
  assert.equal(L.addScheduleDays('2026-01-05', 4), '2026-01-09');
  assert.equal(L.snapToWorkingDay('2026-01-10', { mode: 'workdays', workdays: [] }), '2026-01-12');
});

test('rows group by phase in order, and a collapsed phase keeps its summary span', () => {
  const steps = [
    step('1', '2026-01-10', 5),
    step('2', '2026-01-01', 2, { phase: 'B' }),
    step('3', '2026-01-05', 20, { phase: ' A ' })
  ];
  const open = L.flattenRows(steps, new Set());
  assert.deepEqual(open.map((r) => r.key), ['p:A', 't:1', 't:3', 'p:B', 't:2']);
  assert.deepEqual(open.map((r) => r.index), [0, 1, 2, 3, 4]);
  const closed = L.flattenRows(steps, new Set(['A']));
  assert.deepEqual(closed.map((r) => r.key), ['p:A', 'p:B', 't:2']);
  assert.deepEqual([closed[0].start_date, closed[0].end_date], ['2026-01-05', '2026-01-25']);
});

test('dependency routes are orthogonal and leave and enter bars on the right side', () => {
  for (const type of ['FS', 'SS', 'FF', 'SF']) {
    const sides = L.linkSides(type);
    assert.equal(L.linkTypeFromSides(sides.from, sides.to), type);
    for (const [x1, x2] of [[100, 300], [300, 100], [100, 105]]) {
      for (const [y1, y2] of [[16, 80], [80, 16]]) {
        const { points, d, arrow } = L.routeLink({ x: x1, y: y1 }, { x: x2, y: y2 }, type);
        assert.deepEqual(points[0], [x1, y1]);
        assert.deepEqual(points.at(-1), [x2, y2]);
        for (let i = 1; i < points.length; i++) {
          assert.ok(points[i][0] === points[i - 1][0] || points[i][1] === points[i - 1][1], `${type} diagonal`);
        }
        assert.equal(Math.sign(points[1][0] - x1), sides.from === 'end' ? 1 : -1, `${type} exit`);
        assert.equal(Math.sign(points.at(-2)[0] - x2), sides.to === 'end' ? 1 : -1, `${type} entry`);
        assert.match(d, /^M[\d. LM-]+$/);
        assert.match(arrow, /Z$/);
      }
    }
  }
});

test('link shapes anchor to bars and milestones, and hide with a collapsed phase', () => {
  const scale = scaleOf('day');
  const steps = [
    step('1', '2026-01-10', 5),
    step('2', '2026-01-20', 0, { links: [{ pred_id: '1', type: 'FS', lag_days: 5 }, { pred_id: 'gone', type: 'FS', lag_days: 0 }] })
  ];
  const [shape, ...rest] = L.buildLinkShapes(scale, L.flattenRows(steps, new Set()));
  assert.equal(rest.length, 0);
  assert.equal(shape.points[0][0], L.dateToPx(scale, '2026-01-15'));
  assert.equal(shape.points.at(-1)[0], L.dateToPx(scale, '2026-01-20') - L.MILESTONE_HALF);
  assert.deepEqual([shape.topIndex, shape.bottomIndex], [1, 2]);
  assert.deepEqual(L.buildLinkShapes(scale, L.flattenRows(steps, new Set(['A']))), []);
});

test('connector drops pick the bar and its nearer side, and cycles are detected', () => {
  const scale = scaleOf('day');
  const steps = [
    step('1', '2026-01-10', 5),
    step('2', '2026-01-15', 5, { depends_on: ['1'] }),
    step('3', '2026-01-20', 5, { links: [{ pred_id: '2', type: 'SS', lag_days: 0 }] })
  ];
  const rows = L.flattenRows(steps, new Set());
  const x = L.dateToPx(scale, '2026-01-15');
  const y = 2.5 * L.ROW_HEIGHT;
  assert.deepEqual(L.linkDropTargetAt(scale, rows, x + 4, y), { stepId: '2', side: 'start' });
  assert.deepEqual(L.linkDropTargetAt(scale, rows, x + 150, y), { stepId: '2', side: 'end' });
  assert.equal(L.linkDropTargetAt(scale, rows, x + 400, y), null);
  assert.equal(L.linkDropTargetAt(scale, rows, x, 4), null, 'phase rows take no links');
  assert.equal(L.linkDropTargetAt(scale, rows, x, -4), null);
  assert.deepEqual([...L.dependentStepIds(steps, '1')], ['1', '2', '3']);
  assert.deepEqual([...L.dependentStepIds(steps, '3')], ['3']);
});

test('dragging a free task moves or resizes it, and never below one day', () => {
  const s = step('1', '2026-01-10', 5);
  const pick = (r) => [r.start_date, r.duration_days, r.end_date];
  assert.equal(L.previewBarDrag(s, 'move', 0), s);
  assert.deepEqual(pick(L.previewBarDrag(s, 'move', -3)), ['2026-01-07', 5, '2026-01-12']);
  assert.deepEqual(pick(L.previewBarDrag(s, 'resize-end', 2)), ['2026-01-10', 7, '2026-01-17']);
  assert.deepEqual(pick(L.previewBarDrag(s, 'resize-end', -40)), ['2026-01-10', 1, '2026-01-11']);
  assert.deepEqual(pick(L.previewBarDrag(s, 'resize-start', 2)), ['2026-01-12', 3, '2026-01-15']);
  assert.deepEqual(pick(L.previewBarDrag(s, 'resize-start', 40)), ['2026-01-14', 1, '2026-01-15']);
  const milestone = step('m', '2026-01-10', 0);
  assert.equal(L.previewBarDrag(milestone, 'resize-end', 4), milestone);
  assert.deepEqual(pick(L.previewBarDrag(milestone, 'move', 4)), ['2026-01-14', 0, '2026-01-14']);
});

test('dragging on a working calendar lands on working days and counts only them', () => {
  const s = { ...step('1', '2026-01-07', 3), end_date: '2026-01-10' };
  const moved = L.previewBarDrag(s, 'move', 3, WORK);
  assert.deepEqual([moved.start_date, moved.end_date], ['2026-01-12', '2026-01-15']);
  assert.equal(L.previewBarDrag(s, 'resize-end', 3, WORK).duration_days, 4);
  const shrunk = L.previewBarDrag(s, 'resize-start', 30, WORK);
  assert.deepEqual([shrunk.start_date, shrunk.duration_days], ['2026-01-09', 1]);
});

test('dragging a linked task pins its start and leaves every link alone', () => {
  const steps = [
    step('a', '2026-01-05', 10),
    step('b', '2026-01-05', 2),
    step('c', '2026-01-15', 3, { links: [{ pred_id: 'a', type: 'FS', lag_days: 0 }, { pred_id: 'b', type: 'FS', lag_days: 0 }] })
  ];
  const plan = (c) => ({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps: [steps[0], steps[1], c] });
  const settle = (c) => resolveScheduleDates(plan(c)).schedule.steps[2];
  const c = settle(steps[2]);
  const from = L.linkedStart(plan(c), 'c');
  assert.equal(from, '2026-01-15');
  assert.equal(L.linkedStart(plan(c), 'a'), undefined, 'no links, nothing holds it');

  const dropped = L.previewBarDrag(c, 'move', 5, undefined, from);
  assert.deepEqual(dropped.links, c.links);
  assert.deepEqual(dropped.constraint, { type: 'SNET', date: '2026-01-20' });
  const pinned = settle(dropped);
  assert.equal(pinned.start_date, '2026-01-20');
  assert.equal(L.linkedStart(plan(pinned), 'c'), from, 'its own pin does not count');

  assert.equal(L.previewBarDrag(c, 'move', -4, undefined, from), c, 'its predecessor is not over yet');
  const back = L.previewBarDrag(pinned, 'move', -30, undefined, from);
  assert.deepEqual([back.start_date, back.constraint], ['2026-01-15', undefined], 'dragged back: no pin');

  const longer = L.previewBarDrag(c, 'resize-end', 2, undefined, from);
  assert.deepEqual([longer.duration_days, longer.constraint, longer.links], [5, undefined, c.links]);
  const shorter = L.previewBarDrag(c, 'resize-start', 1, undefined, from);
  assert.deepEqual([shorter.duration_days, shorter.constraint.date], [2, '2026-01-16']);
});

test('dragging a task with a constraint moves its date, and keeps a finish limit as the deadline', () => {
  const drag = (constraint, extra = {}) =>
    L.previewBarDrag(step('c', '2026-01-15', 3, { constraint, ...extra }), 'move', 5, undefined, extra.links && '2026-01-15');
  const links = [{ pred_id: 'a', type: 'FS', lag_days: 0 }];
  assert.deepEqual(drag({ type: 'MSO', date: '2026-01-15' }, { links }).constraint, { type: 'MSO', date: '2026-01-20' });
  assert.deepEqual(drag({ type: 'MFO', date: '2026-01-17' }).constraint, { type: 'MFO', date: '2026-01-22' });
  assert.deepEqual(drag({ type: 'FNLT', date: '2026-01-30' }).constraint, { type: 'FNLT', date: '2026-01-30' });
  const limited = drag({ type: 'FNLT', date: '2026-01-30' }, { links });
  assert.deepEqual([limited.constraint, limited.deadline], [{ type: 'SNET', date: '2026-01-20' }, '2026-01-30']);
});

test('link commands never drop another link between the same two tasks', () => {
  const ss = { pred_id: 'a', type: 'SS', lag_days: 0 };
  const ff = { pred_id: 'a', type: 'FF', lag_days: 2 };
  const plain = step('b', '2026-01-10', 5);
  assert.deepEqual(L.addLinkCommand(plain, ss), { kind: 'add-step-link', targetStepId: 'b', link: ss });
  const both = L.addLinkCommand({ ...plain, links: [ss] }, ff);
  assert.equal(both.kind, 'upsert-step');
  assert.deepEqual(both.step.links, [ss, ff]);
  assert.deepEqual(both.step.depends_on, ['a']);
  const oneLeft = L.removeLinkCommand(both.step, ss);
  assert.deepEqual(oneLeft.step.links, [ff]);
  assert.equal(oneLeft.step.lag_days, 2);
  assert.deepEqual(L.removeLinkCommand(oneLeft.step, ff), { kind: 'remove-step-link', targetStepId: 'b', predId: 'a' });
  const edited = L.replaceLinkCommand(both.step, ss, { pred_id: 'a', type: 'FS', lag_days: -1 });
  assert.deepEqual(edited.step.links.map((l) => `${l.type}${l.lag_days}`), ['FS-1', 'FF2']);
});

test('form helpers: ids, Pset filters and half-typed dates', () => {
  assert.equal(L.newStepId([step('T3', '2026-01-01', 1), step('T1', '2026-01-01', 1)]), 'T4');
  for (const filter of [
    { property: 'Phase', value: 'Piers' },
    { pset: 'Pset_WallCommon', property: 'Status', value: 'New' },
    { property: 'a.b', value: 'x=y' }
  ]) {
    assert.deepEqual(L.parsePsetFilter(L.formatPsetFilter(filter)), filter);
  }
  const custom = { pset: 'Obra.v2', property: 'Fase', value: '1' };
  assert.deepEqual(L.parsePsetFilter(L.formatPsetFilter(custom), 'Obra.v2'), custom);
  assert.equal(L.parsePsetFilter(' =x'), undefined);
  assert.equal(L.isPlausibleDate('2027-01-01'), true);
  assert.equal(L.isPlausibleDate('0202-01-01'), false);
  assert.equal(L.isPlausibleDate(''), false);
});

test('bridge: planner commands reach a store-backed host and snapshots come back', () => {
  const hub = createMemoryBroadcastHub();
  const host = createGanttBridgeTransport('s1', 'host', hub);
  const planner = createGanttBridgeTransport('s1', 'planner', hub);
  const stranger = createGanttBridgeTransport('s2', 'planner', hub);
  const store = createSchedule4dStore();

  const publish = () => {
    const s = store.getState();
    host.send({
      kind: 'snapshot',
      payload: {
        schedule: s.schedule, activeDate: s.activeDate, enabled: s.enabled, visualPreset: s.visualPreset,
        ghostPending: s.ghostPending, colorCompletedOriginal: s.colorCompletedOriginal, useTaskColors: s.useTaskColors,
        unscheduledMode: s.unscheduledMode, showCriticalPath: s.showCriticalPath, selectedStepId: s.selectedStepId,
        canUndo: s.canUndo, canRedo: s.canRedo, stepMatchCounts: {},
        modelSummary: { readyCount: 0, totalElements: 0, unlinkedCount: 0, storeys: [], classes: [], selectionSets: [] },
        selectedElement: null, locale: 'gl'
      }
    });
  };
  store.subscribe(publish);
  host.onMessage((msg) => {
    if (msg.kind === 'ready') publish();
    else if (msg.kind === 'ping') host.send({ kind: 'pong', ts: msg.ts });
    else if (msg.kind === 'upsert-step') store.upsertStep(msg.step);
    else if (msg.kind === 'add-step-link') store.addStepLink(msg.targetStepId, msg.link);
    else if (msg.kind === 'remove-step-link') store.removeStepLink(msg.targetStepId, msg.predId);
    else if (msg.kind === 'set-active-date') store.setActiveDate(msg.date);
    else if (msg.kind === 'undo') store.undo();
  });

  let snapshot = null;
  let pong = null;
  let leaked = 0;
  planner.onMessage((msg) => {
    if (msg.kind === 'snapshot') snapshot = msg.payload;
    if (msg.kind === 'pong') pong = msg.ts;
  });
  stranger.onMessage(() => leaked++);

  planner.send({ kind: 'ready' });
  assert.equal(snapshot.schedule, null);
  assert.equal(snapshot.locale, 'gl');
  planner.send({ kind: 'ping', ts: 42 });
  assert.equal(pong, 42);

  planner.send({ kind: 'upsert-step', step: step('a', '2026-01-05', 5) });
  planner.send({ kind: 'upsert-step', step: step('b', '2026-01-05', 5) });
  const find = (id) => snapshot.schedule.steps.find((s) => s.id === id);
  planner.send(L.addLinkCommand(find('b'), { pred_id: 'a', type: 'FS', lag_days: 0 }));
  assert.equal(find('b').start_date, '2026-01-10');
  assert.notEqual(snapshot.schedule, store.getState().schedule, 'the planner holds a copy');

  planner.send({ kind: 'upsert-step', step: L.previewBarDrag(find('b'), 'move', 3) });
  assert.equal(find('b').start_date, '2026-01-13');
  planner.send({ kind: 'undo' });
  assert.equal(find('b').start_date, '2026-01-10');
  planner.send(L.removeLinkCommand(find('b'), { pred_id: 'a', type: 'FS' }));
  assert.deepEqual(normalizeStepLinks(find('b')), []);
  planner.send({ kind: 'set-active-date', date: '2026-01-07' });
  assert.equal(snapshot.activeDate, '2026-01-07');

  assert.equal(leaked, 0, 'other channels hear nothing');
  planner.dispose();
  store.setActiveDate('2026-01-08');
  assert.equal(snapshot.activeDate, '2026-01-07', 'a disposed planner hears nothing');
});

test('bridge: detached URL carries the view and channel the planner window reads', () => {
  const url = new URL(buildDetachedGanttUrl('https://example.org/app/?x=1', 'abc'));
  assert.deepEqual([url.searchParams.get('view'), url.searchParams.get('channel'), url.searchParams.get('x')], ['gantt', 'abc', '1']);
  assert.equal(ganttChannelName('abc'), ganttChannelName(ganttChannelName('abc')));
});

test('GanttChart.module.css uses only tokens.css colours, with AA contrast for its text', () => {
  const css = readFileSync(path.join(REPO, 'src/ui/components/gantt/GanttChart.module.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = parseCssTokens(readFileSync(path.join(REPO, 'src/ui/styles/tokens.css'), 'utf8'));
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i, 'no literal colours');
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(name in tokens, `${name} is not a token`);

  const color = (name) => parseCssColor(resolveTokenValue(tokens, name));
  const solid = ['--surface-canvas', '--surface-base', '--surface-rail', '--surface-panel', '--surface-elevated', '--surface-hover'];
  for (const [, name] of css.matchAll(/(?:^|[;{\s])color:\s*var\((--[\w-]+)\)/g)) {
    if (name === '--text-inverse') continue; // only used on --accent, checked below
    for (const bg of solid) {
      assert.ok(contrastRatio(color(name), color(bg)) >= 4.5, `${name} on ${bg}`);
    }
  }
  assert.ok(contrastRatio(color('--text-inverse'), color('--accent')) >= 4.5);
  for (const name of ['--status-warn', '--status-ok', '--status-danger', '--border-strong', '--accent-text']) {
    assert.ok(contrastRatio(color(name), color('--surface-base')) >= 3, `${name} bars on the chart`);
  }
});

console.log(`\nt191-gantt-layout-bridge-test: ${passed} passed, ${failed} failed`);
