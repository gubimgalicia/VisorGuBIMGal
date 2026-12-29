// WBS levels, progress, status date, baseline and planned-vs-actual view of the 4D schedule.
// Run: node --experimental-strip-types test/t194-schedule-wbs-tracking-test.mjs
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


const { build4dVisualSnapshot, resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const X = await import('../src/domain/schedule4d/exchange.ts');
const W = await import('../src/domain/schedule4d/wbs.ts');
const K = await import('../src/domain/schedule4d/tracking.ts');
const { formatDay } = await import('../src/shared/i18n/format.ts');
const L = await import('../src/ui/components/gantt/ganttLayout.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { sanitizeSchedule4dPayload, SESSION_SCHEMA_VERSION } = await import('../src/infrastructure/storage/sessionDb.ts');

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
  id, name: id, phase: 'P', kind: 'construct', duration_days: days, start_date: '2026-01-05', end_date: '2026-01-05',
  depends_on: [], lag_days: 0, ifc_guids: [], ...extra
});
const fs = (pred_id) => ({ pred_id, type: 'FS', lag_days: 0 });
const plan = (steps, extra = {}) =>
  resolveScheduleDates({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps, ...extra });
const dates = (r) => r.schedule.steps.map((s) => [s.start_date, s.end_date]);

await test('Progress of a bar: real, and overdue only against the status date', () => {
  const of = (extra, status) => K.progressState(step('a', 5, { end_date: '2026-01-10', ...extra }), status);
  assert.equal(of({}), 'pending');
  assert.equal(of({}, '2026-01-04'), 'pending');
  assert.equal(of({}, '2026-01-05'), 'overdue');
  const begun = { percent_complete: 40, actual_start: '2026-01-05' };
  assert.equal(of(begun), 'active');
  assert.equal(of(begun, '2026-01-08'), 'active');
  assert.equal(of(begun, '2026-01-09'), 'overdue');
  assert.equal(of({ percent_complete: 100, actual_start: '2026-01-05', actual_finish: '2026-01-09' }, '2026-02-01'), 'done');
});

await test('A shown date has its month in letters in every language, and a wrong one stays as it is', () => {
  for (const locale of ['es', 'gl', 'en']) assert.match(formatDay('2026-01-05', locale), /\p{L}{3}.*2026/u);
  assert.equal(formatDay('2026-01-05', 'es'), '05 ene 2026');
  assert.equal(formatDay('nope', 'es'), 'nope');
});

await test('WBS: phases become nested groups with outline numbers, spans and collapse', () => {
  const steps = plan([
    step('a', 2, { phase: 'Tower A / Floor 1' }),
    step('b', 5, { phase: 'Tower A' }),
    step('c', 3, { phase: 'Tower B / Floor 1' }),
    step('d', 9, { phase: ' Tower A /  Floor 2 ' }),
    step('e', 1, { phase: 'Walls/slabs' }),
    step('f', 1, { phase: '' })
  ]).schedule.steps;
  const rows = L.flattenRows(steps, new Set());
  assert.deepEqual(
    rows.map((r) => [r.code, r.level, r.kind === 'phase' ? r.name : r.step.id]),
    [
      ['1', 1, 'Tower A'], ['1.1', 2, 'Floor 1'], ['1.1.1', 2, 'a'], ['1.2', 1, 'b'], ['1.3', 2, 'Floor 2'], ['1.3.1', 2, 'd'],
      ['2', 1, 'Tower B'], ['2.1', 2, 'Floor 1'], ['2.1.1', 2, 'c'],
      ['3', 1, 'Walls/slabs'], ['3.1', 1, 'e'], ['4', 1, ''], ['4.1', 1, 'f']
    ]
  );
  assert.ok(rows.every((r, i) => r.index === i));
  assert.deepEqual([rows[0].stepIds, rows[0].end_date], [['a', 'b', 'd'], '2026-01-14']);
  assert.equal(L.flattenRows(steps, new Set(['Tower A'])).length, rows.length - 5);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);

  const renamed = W.renameWbsGroup(steps, 'Tower A', 'North');
  assert.deepEqual(renamed.map((s) => s.phase.trim()), ['North / Floor 1', 'North', 'Tower B / Floor 1', 'North / Floor 2', 'Walls/slabs', '']);
  assert.equal(W.renameWbsGroup(steps, 'Tower A', '  '), steps);
  assert.equal(W.renameWbsGroup(steps, 'Tower A', 'Tower A'), steps);
  assert.equal(W.renameWbsGroup(steps, '', 'Rest')[5].phase, 'Rest');
  assert.equal(W.renameWbsGroup(steps, '', 'Rest')[0].phase, steps[0].phase);
});

await test('progress: actual dates win over links, and work left is forecast from the status date', () => {
  const A = step('A', 10);
  const B = step('B', 5, { links: [fs('A')] });
  const started = { ...A, actual_start: '2026-01-07', percent_complete: 40 };
  assert.deepEqual(dates(plan([started, B])), [['2026-01-07', '2026-01-17'], ['2026-01-17', '2026-01-22']], 'planned length');
  // 6 days left after the 20th.
  const late = plan([started, B], { status_date: '2026-01-20' });
  assert.deepEqual(dates(late), [['2026-01-07', '2026-01-27'], ['2026-01-27', '2026-02-01']]);
  assert.deepEqual(late.criticalStepIds, ['A', 'B']);
  assert.deepEqual(dates(resolveScheduleDates(late.schedule)), dates(late), 'resolving again changes nothing');
  assert.equal(late.schedule.steps[0].duration_days, 10, 'the planned duration stays');
  assert.deepEqual(dates(plan([started, B], { status_date: '2026-01-08' }))[0], ['2026-01-07', '2026-01-15'], 'ahead');

  const done = plan([{ ...A, actual_start: '2026-01-05', actual_finish: '2026-01-09', percent_complete: 100 }, B], { status_date: '2026-01-20' });
  assert.deepEqual(dates(done), [['2026-01-05', '2026-01-10'], ['2026-01-10', '2026-01-15']]);
  assert.deepEqual(done.criticalStepIds, ['B'], 'finished work is not critical');
  const early = plan([A, { ...B, actual_start: '2026-01-06', percent_complete: 20 }], { status_date: '2026-01-06' });
  assert.equal(early.schedule.steps[1].start_date, '2026-01-06', 'out of sequence');
  assert.ok(early.cpmByStepId.A.totalFloatDays >= 0, 'and it does not make its predecessor late');

  const work = plan([{ ...A, duration_days: 5, actual_start: '2026-01-05', percent_complete: 60 }], {
    calendar: { mode: 'workdays' }, status_date: '2026-01-09'
  });
  assert.deepEqual(dates(work), [['2026-01-05', '2026-01-14']], 'Monday and Tuesday');
  const milestone = plan([step('M', 0, { actual_start: '2026-01-08', actual_finish: '2026-01-08' })]);
  assert.deepEqual(dates(milestone), [['2026-01-08', '2026-01-08']]);
});

await test('percent complete sets the actual dates; started work cannot be dragged away', () => {
  const s = plan([step('A', 10)]).schedule.steps[0];
  const half = K.withPercent(s, 50);
  assert.deepEqual([half.actual_start, half.actual_finish], ['2026-01-05', undefined]);
  assert.equal(K.withPercent(s, 100).actual_finish, '2026-01-14');
  assert.equal(K.withPercent(s, 100, '2026-01-09').actual_finish, '2026-01-09', 'not in the future');
  assert.equal(K.withPercent(s, 0), s);
  assert.equal(K.withPercent(K.withPercent(s, 100), 30).actual_finish, undefined);
  assert.equal(K.withPercent(half, 0).actual_start, undefined);

  assert.equal(L.previewBarDrag(half, 'move', 4), half);
  assert.equal(L.previewBarDrag(half, 'resize-start', 4), half);
  assert.equal(L.previewBarDrag(half, 'resize-end', 3).duration_days, 13);
  const finished = K.withPercent(s, 100);
  assert.equal(L.previewBarDrag(finished, 'resize-end', 3), finished);
  // A late task: its bar is longer than its planned duration.
  const late = plan([half], { status_date: '2026-01-20' }).schedule.steps[0];
  const longer = L.previewBarDrag(late, 'resize-end', 2);
  assert.equal(longer.duration_days, 12);
  assert.equal(longer.end_date, '2026-01-28');
});

await test('unstarted work moves past the status date, and only the first tasks are pinned', () => {
  const base = plan(
    [step('A', 3), step('B', 3, { links: [fs('A')] }), step('C', 3, { start_date: '2026-03-01' }), step('D', 2, { constraint: { type: 'MSO', date: '2026-01-06' } })],
    { status_date: '2026-01-10' }
  ).schedule;
  assert.deepEqual(K.lateStarts(base).map((s) => s.id), ['A', 'B']);
  const moved = K.rescheduleLateStarts(base);
  assert.deepEqual(moved.steps.map((s) => s.start_date), ['2026-01-11', '2026-01-14', '2026-03-01', '2026-01-06']);
  assert.equal(moved.steps[1].constraint, undefined);
  assert.deepEqual(K.lateStarts(moved), []);
  const linked = plan([step('A', 3, { actual_start: '2026-01-05', actual_finish: '2026-01-07', percent_complete: 100 }), step('B', 3, { links: [fs('A')], constraint: { type: 'FNLT', date: '2026-01-12' } })], { status_date: '2026-01-10' }).schedule;
  const b = K.rescheduleLateStarts(linked).steps[1];
  assert.deepEqual([b.start_date, b.constraint, b.deadline, b.links.length], ['2026-01-11', { type: 'SNET', date: '2026-01-11' }, '2026-01-12', 1]);
});

const tracked = (calendar) => {
  const first = plan([step('A', 10), step('B', 5, { links: [fs('A')] }), step('M', 0, { links: [fs('B')] })], calendar ? { calendar } : {}).schedule;
  const baseline = K.makeBaseline(first, '2026-01-02');
  return resolveScheduleDates({
    ...first,
    baseline,
    status_date: '2026-01-20',
    steps: first.steps.map((s) => (s.id === 'A' ? { ...s, actual_start: '2026-01-07', percent_complete: 40 } : s))
  }).schedule;
};

await test('baseline: variance and summary', () => {
  const s = tracked();
  assert.deepEqual(s.steps.map((x) => K.finishVariance(x, s.baseline)), [12, 12, 12]);
  assert.equal(K.finishVariance(step('new', 1), s.baseline), undefined);
  assert.deepEqual(K.trackingSummary(s), {
    finish: '2026-01-31', actualPercent: 27, baselineFinish: '2026-01-19', varianceDays: 12, plannedPercent: 100
  });
  assert.equal(K.percentOf([step('x', 1000, { percent_complete: 100 }), step('y', 1)]), 99, 'never 100 % early');

  const store = createSchedule4dStore();
  store.setSchedule({ ...s, baseline: undefined });
  store.setTracking({ baseline: s.baseline });
  assert.equal(store.getState().schedule.status_date, '2026-01-20', 'the other value stays');
  store.setTracking({ status_date: null });
  assert.equal(store.getState().schedule.status_date, undefined);
  store.undo();
  store.undo();
  assert.equal(store.getState().schedule.baseline, undefined);
});

await test('progress, status date and baseline survive JSON, CSV, MS Project XML and the session', () => {
  for (const calendar of [undefined, { mode: 'workdays', workdays: [1, 2, 3, 4, 5], holidays: ['2026-01-06'] }]) {
    const s = tracked(calendar);
    s.steps.push(...plan([step('Z', 4, { phase: 'P / Q', actual_start: '2026-01-07', actual_finish: '2026-01-08', percent_complete: 100 })], calendar ? { calendar } : {}).schedule.steps);
    const pick = (x) => x.steps.map((v) => [v.id, v.phase, v.start_date, v.end_date, v.duration_days, v.percent_complete ?? 0, v.actual_start, v.actual_finish]);
    const json = X.parseScheduleJson(X.serializeScheduleJson(s));
    const xml = X.parseMsProjectXmlDetailed(X.exportMsProjectXml(s));
    const session = sanitizeSchedule4dPayload({ version: SESSION_SCHEMA_VERSION, data: { schedule: s } }).schedule;
    for (const back of [json, xml.schedule, session]) {
      assert.deepEqual(pick(back), pick(s));
      assert.equal(back.status_date, s.status_date);
      assert.deepEqual(back.baseline.steps, s.baseline.steps);
    }
    assert.ok(Object.values(xml.warnings).flat().every((n) => n === 0), JSON.stringify(xml.warnings));
    if (!calendar) {
      const csv = X.parseScheduleCsv(X.exportScheduleCsv(s));
      assert.deepEqual(csv.steps.map((v) => [v.actual_start, v.actual_finish, v.percent_complete ?? 0]), s.steps.map((v) => [v.actual_start, v.actual_finish, v.percent_complete ?? 0]));
    }
  }
  const text = X.exportMsProjectXml(tracked());
  assert.match(text, /<PercentComplete>70<\/PercentComplete>/, '14 of 20 days: its own way of counting');
  // Edited in MS Project afterwards: the new figure wins over our note.
  const edited = X.parseMsProjectXml(text.replace('<PercentComplete>70<', '<PercentComplete>90<'));
  assert.equal(edited.steps[0].percent_complete, 90);
});

await test('MS Project export nests the summaries', () => {
  const steps = [step('a', 2, { phase: 'T / F1' }), step('b', 5, { phase: 'T' }), step('c', 1, { phase: 'T / F2', links: [fs('b')] })];
  const xml = X.exportMsProjectXml(plan(steps).schedule);
  const outline = [...xml.matchAll(/<Name>([^<]*)<\/Name>(?:\s*<WBS>[^<]*<\/WBS>)?\s*<OutlineNumber>([^<]*)<\/OutlineNumber>\s*<OutlineLevel>(\d)/g)].map((m) => m.slice(1));
  assert.deepEqual(outline, [['T', '1', '1'], ['F1', '1.1', '2'], ['a', '1.1.1', '3'], ['b', '1.2', '2'], ['F2', '1.3', '2'], ['c', '1.3.1', '3']]);
  assert.deepEqual(X.parseMsProjectXml(xml).steps.map((s) => s.phase), ['T / F1', 'T', 'T / F2']);
});

await test('planned-vs-actual view: late, early and on-plan elements', () => {
  const first = plan([step('late', 5), step('early', 5, { start_date: '2026-02-01' }), step('ok', 5), step('later', 5, { start_date: '2026-03-01' })]).schedule;
  const now = resolveScheduleDates({
    ...first,
    baseline: K.makeBaseline(first, '2026-01-02'),
    steps: first.steps.map((s) => (s.id === 'late' ? { ...s, start_date: '2026-01-20' } : s.id === 'early' ? { ...s, start_date: '2026-01-06' } : s))
  }).schedule;
  const matches = { late: { m: [1] }, early: { m: [2] }, ok: { m: [3] }, later: { m: [4] } };
  const view = (variance) => build4dVisualSnapshot(now, '2026-01-12', matches, ['m'], { variance });
  const v = view(true);
  const at = (id) => v.displayByModel.get('m').entries.get(id);
  assert.deepEqual([at(1), at(2), at(3), at(4)], ['visible', 'visible', 'visible', 'ghost']);
  assert.deepEqual(v.presentMatches.m, [2, 3], 'late work is shown, but it is not on site for clashes');
  const colors = v.colorsByModel.get('m');
  assert.equal(new Set([1, 2, 3, 4].map((id) => colors.get(id))).size, 4);
  assert.equal(v.legend.reduce((n, l) => n + l.count, 0), 4);
  assert.equal(view(false).displayByModel.get('m').entries.get(1), 'ghost');
});

console.log(`t194-schedule-wbs-tracking-test: ${passed} passed`);
