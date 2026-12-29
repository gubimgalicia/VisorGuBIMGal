// C6: importing from MS Project or P6 says which resources and costs were left out.
// Run: node --experimental-strip-types test/t205-import-dropped-data-test.mjs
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

const { exportMsProjectXml, parseMsProjectXmlDetailed } = await import('../src/domain/schedule4d/exchange.ts');
const { parseXer } = await import('../src/domain/schedule4d/exchangeXer.ts');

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

/** Builds a minimal valid XER file from table definitions. */
function makeXer(tables) {
  const lines = ['ERMHDR\t19.12\t2026-01-01\tProject\tadmin\tadmin\tdbxDatabaseNoName\tProject Management\tEUR'];
  for (const [name, fields, rows] of tables) {
    lines.push(`%T\t${name}`);
    lines.push(`%F\t${fields.join('\t')}`);
    for (const row of rows) {
      lines.push(`%R\t${row.join('\t')}`);
    }
  }
  lines.push('%E');
  return lines.join('\r\n') + '\r\n';
}

const dropped = ({ warnings }) => [warnings.droppedResources, warnings.droppedCosts];

const mspTask = (uid, inner = '', { summary = 0, level = 1 } = {}) =>
  `<Task><UID>${uid}</UID><Name>T${uid}</Name><OutlineLevel>${level}</OutlineLevel><Summary>${summary}</Summary>` +
  `<Start>2026-01-05T08:00:00</Start><Duration>PT8H0M0S</Duration>${inner}</Task>`;
const mspFile = (tasks, rest = '') =>
  `<?xml version="1.0"?><Project xmlns="http://schemas.microsoft.com/project"><Name>P</Name>` +
  `<StartDate>2026-01-05T08:00:00</StartDate><Tasks>${tasks}</Tasks>${rest}</Project>`;

await test('MS Project: imports Work resources and counts only dropped Material/Cost resources, not UID 0 or blank rows', () => {
  const resources =
    '<Resources><Resource><UID>0</UID></Resource><Resource><UID>1</UID><Name>Crew</Name><Type>1</Type></Resource>' +
    '<Resource><UID>2</UID><Name>Concrete</Name><Type>0</Type></Resource>' +
    '<Resource><UID>3</UID><IsNull>1</IsNull></Resource>' +
    '<Resource><UID>4</UID><Name>Permit Fee</Name><Type>2</Type></Resource></Resources>';
  const read = parseMsProjectXmlDetailed(mspFile(mspTask(1), resources));
  assert.deepEqual(dropped(read), [2, 0]);
  assert.deepEqual(
    read.schedule.resources?.map((r) => [r.name, r.kind, r.units]),
    [['Crew', 'crew', 1]]
  );
  assert.equal(read.schedule.steps.length, 1);
});

await test('MS Project: counts each task with a cost once, and a summary only for its fixed cost', () => {
  const tasks =
    mspTask(0, '<Cost>900</Cost>', { summary: 1, level: 0 }) +
    mspTask(1, '<Cost>900</Cost><FixedCost>0</FixedCost>', { summary: 1 }) +
    mspTask(2, '<Cost>500.5</Cost><FixedCost>100</FixedCost>', { level: 2 }) +
    mspTask(3, '<Cost>0</Cost><Baseline><Number>0</Number><Cost>80</Cost></Baseline>', { level: 2 }) +
    mspTask(4, '<Cost>0</Cost>', { level: 2 }) +
    mspTask(5, '', { level: 2 }) +
    mspTask(6, '<Cost>50</Cost><FixedCost>50</FixedCost>', { summary: 1 }) +
    mspTask(7, '', { level: 2 });
  const assignments =
    '<Assignments><Assignment><TaskUID>5</TaskUID><Cost>30</Cost></Assignment>' +
    '<Assignment><TaskUID>2</TaskUID><Cost>400</Cost></Assignment>' +
    '<Assignment><TaskUID>7</TaskUID><Cost>0</Cost></Assignment></Assignments>';
  // 2, 3, 5, and the fixed cost of summary 6.
  assert.deepEqual(dropped(parseMsProjectXmlDetailed(mspFile(tasks, assignments))), [0, 4]);
});

await test('MS Project: a file without them, and our own export, give no warning', () => {
  const read = parseMsProjectXmlDetailed(mspFile(mspTask(1)));
  assert.deepEqual(dropped(read), [0, 0]);
  assert.deepEqual(dropped(parseMsProjectXmlDetailed(exportMsProjectXml(read.schedule))), [0, 0]);
});

const xerFile = (extra = []) =>
  makeXer([
    ['PROJECT', ['proj_id', 'proj_short_name', 'plan_start_date'], [['1', 'One', '2026-01-05 08:00'], ['2', 'Two', '2026-01-05 08:00']]],
    ['PROJWBS', ['wbs_id', 'proj_id', 'proj_node_flag', 'wbs_name', 'orig_cost'], [['10', '1', 'Y', 'One', '0'], ['11', '1', 'N', 'Floor', '1200'], ['20', '2', 'Y', 'Two', '']]],
    ['TASK', ['task_id', 'proj_id', 'wbs_id', 'task_code', 'task_name', 'task_type', 'target_drtn_hr_cnt', 'early_start_date'], [
      ['100', '1', '11', 'A', 'A', 'TT_Task', '8', '2026-01-05 08:00'],
      ['101', '1', '11', 'B', 'B', 'TT_Task', '8', '2026-01-05 08:00'],
      ['102', '1', '11', 'C', 'C', 'TT_Task', '8', '2026-01-05 08:00'],
      ['103', '1', '11', 'L', 'L', 'TT_LOE', '8', '2026-01-05 08:00'],
      ['200', '2', '20', 'D', 'D', 'TT_Task', '8', '2026-01-05 08:00']
    ]],
    ...extra
  ]);

await test('P6: imports RT_Labor/RT_Equip, counts only dropped materials/unknown types and roles once, and costs of imported project only', () => {
  const xer = xerFile([
    ['RSRC', ['rsrc_id', 'role_id', 'rsrc_name', 'rsrc_type'], [
      ['1', '7', 'Crew', 'RT_Labor'],
      ['2', '', 'Crane', 'RT_Equip'],
      ['3', '', 'Concrete', 'RT_Mat'],
      ['4', '', 'Unknown', '']
    ]],
    ['TASKRSRC', ['taskrsrc_id', 'task_id', 'rsrc_id', 'role_id', 'target_cost', 'act_reg_cost', 'act_ot_cost', 'remain_cost'], [
      ['1', '100', '1', '7', '500', '0', '0', '500'],
      ['2', '100', '2', '', '300', '0', '0', '300'],
      ['3', '101', '', '9', '0', '0', '0', '0'],
      ['4', '103', '2', '', '0,75', '', '', ''],
      ['5', '200', '2', '', '40', '', '', '']
    ]],
    ['PROJCOST', ['cost_item_id', 'task_id', 'target_cost', 'act_cost', 'remain_cost'], [['1', '100', '10', '0', '10'], ['2', '102', '0', '25', '0']]]
  ]);
  // Dropped resources: Material (3), unknown type (4), and role-only (9). Costs: A, C, L and the budget of the floor.
  const p1 = parseXer(xer, '1');
  assert.deepEqual(dropped(p1), [3, 4]);
  assert.deepEqual(
    p1.schedule.resources?.map((r) => [r.name, r.kind]),
    [['Crew', 'crew'], ['Crane', 'machine']]
  );
  // The role belongs only to the first project.
  assert.deepEqual(dropped(parseXer(xer, '2')), [2, 1]);
});

await test('P6: without resource and cost tables only the budget of the WBS counts', () => {
  assert.deepEqual(dropped(parseXer(xerFile(), '1')), [0, 1]);
  assert.deepEqual(dropped(parseXer(xerFile(), '2')), [0, 0]);
});

console.log(`t205-import-dropped-data-test: ${passed} passed`);
