// What the second review of the bug hunt found in the fixes of rounds 2 to 6.
// Run: node --experimental-strip-types test/t285-hunt-second-review-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const load = (name) => import(`../src/domain/cost/${name}.ts`);
const { readBudget } = await load('readBudget');
const { runLocalAssistant } = await load('budgetAssistant');
const { evaluateSafetyStudy, workLeavesOf } = await load('safetyHealth');
const { parsePdfPlan } = await load('pdfPlanReader');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const parse = (records) => {
  const found = readBudget(latin(`~V|x|FIEBDC-3/2020|p||ANSI||2|~K|2\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|${records}`));
  assert.ok(found.ok);
  return found.value;
};
const WORK = '~C|A|m|a|100|~C|B|m|casco|100|~C|D|m|valla|100|';

await test('no order gets a summary as if it had been done', () => {
  const read = parse(`~C|R##||O||~D|R##|01#\\1\\1\\|~C|01#||c||~D|01#|A\\1\\10\\|${WORK}`);
  const ask = (text, locale) => runLocalAssistant(text, read, locale);
  for (const [locale, refusal, orders] of [
    ['es-ES', /No se entiende la orden/, ['modifica el precio de A a 30', 'mueve A al capítulo 01', 'multiplica los precios por 2', 'aplica un 5% de baja', '¿puedes borrar la partida A?', 'no subas precios 5%', 'quiero duplicar A']],
    ['gl-ES', /Non se entende a orde/, ['mude o prezo de A a 30', 'modifica a medición de A a 2', 'podes eliminar A']],
    ['en-GB', /was not understood/, ['modify price A to 30', 'apply 5% discount', 'update price A to 30', 'can you delete A']]
  ])
    for (const order of orders) {
      const reply = ask(order, locale);
      assert.equal(reply.proposal, undefined, order);
      assert.match(reply.text, refusal, order);
    }
  // Whatever else is not known is said before the summary, and what asks for it has it alone.
  assert.match(ask('cuánto cuesta A', 'es-ES').text, /^No se ha entendido/);
  for (const question of ['resumen', '¿Cuál es el total?', 'PEM', '¿Cuánto cuesta la obra?']) assert.match(ask(question, 'es-ES').text, /^Resumen del presupuesto/, question);
});

await test('no chapter of safety is part of the work, wherever it is', () => {
  const two = parse(`~C|R##||O||~D|R##|01#\\1\\1\\S1#\\1\\1\\S2#\\1\\1\\|~C|01#||obra||~D|01#|A\\1\\10\\|~C|S1#||Seguridad y salud||~D|S1#|B\\1\\1\\|~C|S2#||Seguridad y salud||~D|S2#|D\\1\\1\\|${WORK}`);
  const inside = parse(`~C|R##||O||~D|R##|01#\\1\\1\\|~C|01#||obra||~D|01#|A\\1\\10\\S1#\\1\\1\\|~C|S1#||Seguridad y salud||~D|S1#|B\\1\\1\\|${WORK}`);
  for (const read of [two, inside]) {
    assert.deepEqual(workLeavesOf(read).map((i) => i.code), ['A']);
    assert.equal(evaluateSafetyStudy(read).workPem, 1000);
    assert.equal(evaluateSafetyStudy(read).existingChapter?.pem, 100);
  }
});

await test('the time to read a PDF grows as the file does', async () => {
  const pdf = (n) => {
    const parts = ['%PDF-1.4\n'];
    for (let i = 0; i < n; i++) parts.push(`${10 + 2 * i} 0 obj\n<</Length ${11 + 2 * i} 0 R>>\nstream\n${'0 0 m 10 10 l S\n'.repeat(60)}endstream\nendobj\n${11 + 2 * i} 0 obj\n960\nendobj\n`);
    return latin(`${parts.join('')}2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]/Contents 10 0 R>>\nendobj\n`);
  };
  const timed = async (bytes) => {
    const from = performance.now();
    assert.equal((await parsePdfPlan(bytes)).pages[0].entities.length, 60);
    return performance.now() - from;
  };
  const [small, big] = [pdf(1000), pdf(8000)];
  await timed(small);
  const [a, b] = [await timed(small), await timed(big)];
  // Eight times more: 64 times longer when each one searches the whole file.
  assert.ok(b < 25 * Math.max(a, 20), `${Math.round(a)} ms, ${Math.round(b)} ms`);
});

console.log(`t285: ${passed} passed`);
