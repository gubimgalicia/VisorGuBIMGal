// What is typed in the task table: predecessors, actual dates, new tasks and links in sequence.
// Run: node --experimental-strip-types test/t222-table-edit-test.mjs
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

const T = await import('../src/ui/components/gantt/tableEdit.ts');
const { linkInSequence } = await import('../src/ui/components/gantt/ganttBulk.ts');
const { predecessorsText, stepCodes } = await import('../src/ui/components/gantt/ganttView.ts');
const { normalizeStepLinks } = await import('../src/domain/schedule4d/types.ts');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const link = (pred_id, type = 'FS', lag_days = 0) => ({ pred_id, type, lag_days });
const step = (id, links = [], extra = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: 5, start_date: '2026-01-05', end_date: '2026-01-10',
  depends_on: links.map((l) => l.pred_id), lag_days: 0, links, ifc_guids: [], ...extra
});
const brief = (links) => links.map((l) => `${l.pred_id}${l.type}${l.lag_days}`).join(' ');

test('predecessors are read as they are shown, and as people write them', () => {
  const steps = [step('A100'), step('B-1'), step('C'), step('D')];
  const codes = stepCodes(steps); // 1.1 to 1.4
  const read = (text, of = steps[3]) => {
    const result = T.parsePredecessors(text, of, steps, codes);
    return result.links ? brief(result.links) : result.error.reason;
  };
  assert.equal(read('1.1; 1.2SS+2'), 'A100FS0 B-1SS2');
  assert.equal(read('1.1fc, 1.2 cc − 3 d,1.3+4'), 'A100FS0 B-1SS-3 CFS4');
  assert.equal(read('a100FF-1; B-1'), 'A100FF-1 B-1FS0', 'by id');
  assert.equal(read('1.1SS; 1.1FF'), 'A100SS0 A100FF0');
  assert.equal(read('1.1; 1.1'), 'A100FS0');
  assert.equal(read('  '), '');
  assert.deepEqual(['1.9', '1', '1.1XX', '1.1+', '1.4'].map((x) => read(x)), ['unknown', 'unknown', 'unknown', 'unknown', 'self']);
  const all = [link('A100', 'SF', -2), link('C'), link('gone', 'FS', 1)];
  const full = step('D', all);
  assert.equal(read(predecessorsText(full, codes), full), brief(all), 'what is shown can be typed back');
  assert.equal(read('?gone'), 'unknown', 'a missing task cannot be added');
});

test('a predecessor that closes a cycle is refused, and an old cycle can be corrected', () => {
  const chain = [step('A'), step('B', [link('A')]), step('C', [link('B')])];
  assert.deepEqual(T.parsePredecessors('1.3', chain[0], chain, stepCodes(chain)), { error: { reason: 'cycle', text: '1.3' } });
  const loop = [step('A', [link('B'), link('C')]), step('B', [link('A')]), step('C')];
  assert.equal(brief(T.parsePredecessors('1.2; 1.3+1', loop[0], loop, stepCodes(loop)).links), 'BFS0 CFS1');
});

test('an outline number wins over the same id of another task', () => {
  const steps = [step('1.2'), step('1.1'), step('X')];
  assert.equal(brief(T.parsePredecessors('1.1', steps[2], steps, stepCodes(steps)).links), '1.2FS0');
});

test('actual dates and progress never disagree', () => {
  const pick = (s) => s && [s.percent_complete, s.actual_start, s.actual_finish];
  const plain = step('A');
  assert.deepEqual(pick(T.withActualStart(plain, '2026-01-07')), [undefined, '2026-01-07', undefined]);
  assert.deepEqual(pick(T.withActualFinish(plain, '2026-01-09')), [100, '2026-01-05', '2026-01-09']);
  assert.deepEqual(pick(T.withActualFinish(plain, '2026-01-02')), [100, '2026-01-02', '2026-01-02']);
  const done = step('A', [], { percent_complete: 100, actual_start: '2026-01-06', actual_finish: '2026-01-09' });
  assert.equal(T.withActualStart(done, '2026-01-10'), null);
  assert.equal(T.withActualFinish(done, '2026-01-05'), null);
  assert.deepEqual(pick(T.withActualFinish(done, '')), [99, '2026-01-06', undefined]);
  assert.deepEqual(pick(T.withActualStart(done, '')), [undefined, undefined, undefined]);
  assert.equal(T.withActualStart(done, '2026-01-06'), done);
});

test('linking in sequence adds only what is missing and never closes a cycle', () => {
  const steps = [step('A'), step('B', [link('A', 'SS', 2)]), step('C'), step('D')];
  const chain = linkInSequence(steps, ['A', 'B', 'C', 'D']);
  assert.deepEqual([chain.added, chain.skipped], [2, 0]);
  assert.deepEqual(chain.steps.map((s) => brief(normalizeStepLinks(s))), ['', 'ASS2', 'BFS0', 'CFS0']);
  const back = linkInSequence([step('A', [link('C')]), step('B'), step('C')], ['A', 'B', 'C']);
  assert.deepEqual([back.added, back.skipped], [1, 1]);
  const long = Array.from({ length: 5000 }, (_, i) => step(`S${i}`));
  const start = Date.now();
  assert.equal(linkInSequence(long, long.map((s) => s.id)).added, 4999);
  assert.ok(Date.now() - start < 2000, 'a long plan is quick');
});

test('a new task goes on from the given one, in its group, with a free id', () => {
  const steps = [step('T1', [], { phase: 'Walls' }), step('T3', [], { phase: 'Roof' })];
  const made = T.blankStep(steps, undefined, steps[0]);
  assert.deepEqual([made.id, made.phase, brief(made.links), made.start_date], ['T4', 'Walls', 'T1FS0', '2026-01-10']);
  assert.deepEqual(T.blankStep([]).links, []);
});

console.log(`t222-table-edit-test: ${passed} passed`);
