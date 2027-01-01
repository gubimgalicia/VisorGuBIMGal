// Import of a plan with its report: what a file loses, whose tasks move, and how long the report stays.
// Run: node --experimental-strip-types test/t221-import-report-test.mjs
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

const { decodeXer, parseXer } = await import('../src/domain/schedule4d/exchangeXer.ts');

const { readImportedPlan } = await import('../src/domain/schedule4d/importPlan.ts');
const { createSchedule4dStore, schedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { chooseImportedProject, importScheduleFile, saveScheduleFile } = await import('../src/ui/stores/scheduleFiles.ts');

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

const bytes = (text) => new TextEncoder().encode(text);
const task = (uid, name, start, finish, extra = '') =>
  `<Task><UID>${uid}</UID><Name>${name}</Name><OutlineLevel>1</OutlineLevel><Start>${start}T08:00:00</Start><Finish>${finish}T17:00:00</Finish><Duration>PT40H0M0S</Duration>${extra}</Task>`;
/** The second task starts in the file before the one it waits for has ended. */
const XML = `<Project><Name>P</Name><StartDate>2026-01-05T08:00:00</StartDate><Tasks>${task(1, 'Dig', '2026-01-05', '2026-01-09')}${task(2, 'Pour', '2026-01-07', '2026-01-13', '<PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type></PredecessorLink>')}${task(3, 'Off', '2026-01-05', '2026-01-09', '<Active>0</Active>')}</Tasks></Project>`;
const XER = [
  '%T\tPROJECT', '%F\tproj_id\tproj_short_name', '%R\t1\tNorth', '%R\t2\tSouth', '%R\t3\tNothing',
  '%T\tTASK', '%F\ttask_id\tproj_id\ttask_type\ttask_code\ttask_name\ttarget_drtn_hr_cnt\tearly_start_date',
  '%R\t1\t1\tTT_Task\tA1\tWall\t40\t2026-01-05 08:00', '%R\t2\t1\tTT_LOE\tA2\tWatch\t40\t2026-01-05 08:00',
  '%R\t3\t2\tTT_Task\tS1\tSouth work\t8\t2026-02-02 08:00', '%E'
].join('\r\n');
const kinds = (report) => report.notes.map((n) => `${n.group}:${n.kind}:${n.count}`);

await test('MS Project: the report groups what changed and names the tasks that moved', () => {
  const { schedule, report } = readImportedPlan('Plan.XML', bytes(XML));
  assert.equal(report.taskCount, 2);
  assert.deepEqual(kinds(report), ['dates:movedTasks:1', 'dropped:inactiveTasks:1']);
  assert.deepEqual(report.notes[0].stepIds, [schedule.steps.find((s) => s.name === 'Pour').id]);
  assert.equal(report.projects, undefined);
});

await test('P6: the projects of the file go in the report, and one of them can be asked for', () => {
  const first = readImportedPlan('plan.xer', bytes(XER)).report;
  assert.deepEqual([first.projectId, first.projects.length, kinds(first)], ['1', 3, ['dropped:skippedActivities:1']]);
  const other = readImportedPlan('plan.xer', bytes(XER), '2');
  assert.deepEqual([other.report.projectId, other.schedule.steps.map((s) => s.id)], ['2', ['S1']]);
});

await test('a failed import keeps the plan, and a project without tasks keeps the one chosen', () => {
  const state = () => schedule4dStore.getState();
  importScheduleFile('plan.xer', bytes(XER));
  const plan = state().schedule;
  chooseImportedProject('3');
  assert.equal(state().schedule, plan);
  assert.ok(state().importReport.error);
  assert.equal(state().importReport.projectId, '1');
  chooseImportedProject('2');
  assert.deepEqual([state().schedule.steps[0].id, state().importReport.error], ['S1', undefined]);
  const south = state().schedule;
  importScheduleFile('bad.json', bytes('{'));
  assert.equal(state().schedule, south);
  assert.equal(state().importReport.fileName, 'bad.json');
  chooseImportedProject('1');
  assert.equal(state().schedule, south, 'the P6 file is no longer the one imported');
});

await test('the report lasts through edits and goes when its plan goes', () => {
  const fresh = () => {
    const store = createSchedule4dStore();
    const { schedule, report } = readImportedPlan('plan.xml', bytes(XML));
    store.loadImported(schedule, report);
    return store;
  };
  const rename = (store, i) => store.upsertStep({ ...store.getState().schedule.steps[0], name: `N${i}` });
  let store = fresh();
  rename(store, 1);
  assert.ok(store.getState().importReport);
  store.undo();
  assert.ok(store.getState().importReport, 'undoing an edit');
  store.undo();
  assert.equal(store.getState().importReport, null, 'undoing the import');
  store = fresh();
  store.setSchedule(null);
  assert.equal(store.getState().importReport, null, 'clearing the plan');
  store = fresh();
  for (let i = 0; i < 60; i++) rename(store, i);
  for (let i = 0; i < 50; i++) store.undo();
  assert.ok(store.getState().importReport, 'more edits than the history holds');
});

await test('saving gives the name of the file only when it was saved', async () => {
  const { schedule } = readImportedPlan('plan.xml', bytes(XML));
  const seen = [];
  const port = (answer) => ({ saveFile: async (o) => (seen.push(o.extensions[0]), answer) });
  for (const format of ['json', 'xml', 'csv']) assert.ok((await saveScheduleFile(port(true), schedule, format)).endsWith(`.${format}`));
  assert.equal(await saveScheduleFile(port(false), schedule, 'csv'), null);
  assert.deepEqual(seen, ['json', 'xml', 'csv', 'csv']);
});

console.log(`\n${passed} passed`);
