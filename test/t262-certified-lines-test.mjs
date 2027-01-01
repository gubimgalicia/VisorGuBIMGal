// Certifying line by line, and by the elements of the model (`certifiedLines.ts`).
// Run: node --experimental-strip-types test/t262-certified-lines-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { findItem } = await import('../src/domain/cost/budgetRows.ts');
const C = await import('../src/domain/cost/certification.ts');
const L = await import('../src/domain/cost/certifiedLines.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { applyEdit, certificationEdit } = await import('../src/ui/components/cost/budgetBridge.ts');
const { proposal } = await import('../src/ui/components/cost/budgetTools.ts');
const { buildCertificationColorScheme } = await import('../src/ui/viewer/costColors.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const G = (n) => `2Bc35DGubim000000000${String(n).padStart(2, '0')}`;
// P: three walls and a deduction, 10+8+8-2 = 24. Q: with a factor of 1.1, 5+5 = 10 → 11. S: measured by hand.
const bytes = latin(
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|~C|R##||Obra|0|~D|R##|A#\\1\\1\\|~C|A#||a|' +
    '~D|A#|P\\1\\24\\Q\\1.1\\10\\S\\1\\7\\%C\\1\\0.1\\|~C|P|m2|Muro|10|~C|Q|m|Zocalo|4|~C|S|ud|Puerta|200|~C|%C|%|Control||' +
    `~M|A#\\P|1\\1\\|24|\\Muros planta baja\\\\\\\\\\\\Muro 1#${G(1)}\\1\\10\\\\\\\\Muro 2#${G(2)}\\1\\8\\\\\\\\Muro 2#${G(2)}\\1\\8\\\\\\\\Hueco#${G(1)}\\-1\\2\\\\\\|` +
    `~M|A#\\Q|1\\2\\|10|\\Tramo a#${G(1)}#${G(2)}\\1\\5\\\\\\\\Tramo b#${G(3)}\\1\\5\\\\\\|`
);
const open = async () => {
  const store = createBudgetStore(async (b, c) => readBudget(b, c));
  await store.open(new File([bytes], 'a.bc3'));
  store.putCertification({ number: 1, date: '2026-10-31', quantities: {} });
  return store;
};
const read = (s) => s.getState().read;
const cert = (s, n = 1) => s.getState().certifications.find((c) => c.number === n);
const item = (s, id) => findItem(read(s).budget.root, id);
const rows = (s, id, c = cert(s)) => L.linesOf(read(s).budget, item(s, id), c);
/** Certifies rows of an item: { place: quantity }. */
const put = (s, id, quantities, rest) => {
  const next = L.certifyLines(read(s).budget, cert(s), [{ item: item(s, id), rows: new Map(Object.entries(quantities).map(([k, v]) => [Number(k), v])), rest }]);
  return s.putCertification(next, 1);
};
const pem = (s, n = 1) => C.certifiedPem(read(s).budget, read(s).amounts, cert(s, n));

await test('the fixture is what the tests say', async () => {
  const s = await open();
  assert.deepEqual([item(s, 'A/P').quantity, item(s, 'A/Q').quantity, item(s, 'A/Q').factor], [24, 11, 1.1]);
  assert.deepEqual(rows(s, 'A/P').rows.map((r) => r.whole), [0, 10, 8, 8, -2]);
});

await test('lines add up to the quantity of the item, with its factor, and all of them are the whole item', async () => {
  const s = await open();
  put(s, 'A/P', { 1: 10, 4: -2 });
  assert.equal(cert(s).quantities['A/P'], 8);
  put(s, 'A/P', { 2: 3.5 });
  assert.equal(cert(s).quantities['A/P'], 11.5);
  put(s, 'A/P', { 2: 8, 3: 8 });
  assert.equal(cert(s).quantities['A/P'], 24);
  put(s, 'A/Q', { 0: 5 });
  assert.equal(cert(s).quantities['A/Q'], 5.5);
  assert.equal(pem(s), 262, 'the percentage is certified on its own, as always');
  put(s, 'A/P', { 1: 0, 2: 0, 3: 0, 4: 0 });
  assert.equal('A/P' in cert(s).quantities, false);
  assert.deepEqual(Object.keys(cert(s).lines), ['A/Q']);
  put(s, 'A/Q', { 0: 0 });
  assert.equal('lines' in cert(s), false);
});

await test('of two equal lines, the certified one is the one that was chosen', async () => {
  const s = await open();
  put(s, 'A/P', { 3: 8 });
  assert.deepEqual(rows(s, 'A/P').rows.map((r) => r.quantity), [0, 0, 0, 8, 0]);
  put(s, 'A/P', { 2: 8 });
  assert.equal(cert(s).quantities['A/P'], 16);
});

await test('one that was certified whole by its quantity has all its lines, and a part of it is told apart', async () => {
  const s = await open();
  s.putCertification({ ...cert(s), quantities: { 'A/P': 24, 'A/Q': 2 } }, 1);
  assert.deepEqual(rows(s, 'A/P').rows.map((r) => r.quantity), [0, 10, 8, 8, -2]);
  put(s, 'A/P', { 1: 0 });
  assert.equal(cert(s).quantities['A/P'], 14);
  assert.deepEqual([rows(s, 'A/Q').rest, rows(s, 'A/Q').rows.map((r) => r.quantity)], [2, [0, 0]]);
  put(s, 'A/Q', { 1: 5 });
  assert.equal(cert(s).quantities['A/Q'], 7.5, 'what there was is not taken away on its own');
  put(s, 'A/Q', {}, 0);
  assert.equal(cert(s).quantities['A/Q'], 5.5);
});

await test('a quantity written by hand, or taken from the plan, leaves the lines behind', async () => {
  const s = await open();
  put(s, 'A/P', { 1: 10 });
  put(s, 'A/Q', { 0: 5 });
  s.putCertification({ ...cert(s), quantities: { ...cert(s).quantities, 'A/P': 12 } }, 1);
  assert.deepEqual(Object.keys(cert(s).lines), ['A/Q']);
  assert.equal(rows(s, 'A/P').rest, 12);
  s.putCertification({ ...cert(s), date: '2026-11-30' }, 1);
  assert.deepEqual(Object.keys(cert(s).lines), ['A/Q']);
  const allocation = { byItem: new Map([['A/Q', [{ stepId: 't', share: 1 }]]]), byStep: new Map() };
  s.putCertification(proposal(read(s), allocation, { steps: [{ id: 't', percent_complete: 100 }] }, cert(s), null), 1);
  assert.equal(cert(s).quantities['A/Q'], 11);
  assert.equal('lines' in cert(s), false);
  s.undoCertification();
  assert.deepEqual(Object.keys(cert(s).lines), ['A/Q']);
});

await test('changing the measurement takes nothing from what is certified', async () => {
  const s = await open();
  put(s, 'A/P', { 1: 10, 2: 8 });
  const lines = () => item(s, 'A/P').lines;
  const before = pem(s);
  // Another text, the element measured again, and one line less.
  s.edit({ do: 'lines', id: 'A/P', lines: lines().map((l, i) => (i === 1 ? { ...l, comment: 'Muro uno' } : l)) });
  assert.deepEqual(rows(s, 'A/P').rows.map((r) => [r.at, r.quantity]), [[0, 0], [1, 10], [2, 8], [3, 0], [4, 0]]);
  s.edit({ do: 'lines', id: 'A/P', lines: lines().map((l, i) => (i === 2 ? { ...l, dims: [1, 9, null, null] } : l)) });
  // Two walls are called the same: the certified one is the one that still measures 8.
  assert.deepEqual(rows(s, 'A/P').rows.map((r) => [r.whole, r.quantity]), [[0, 0], [10, 10], [9, 0], [8, 8], [-2, 0]]);
  s.edit({ do: 'lines', id: 'A/P', lines: lines().filter((_, i) => i !== 1) });
  const now = rows(s, 'A/P').rows;
  assert.deepEqual([now.at(-1).at, now.at(-1).quantity, now.at(-1).line.comment], [null, 10, 'Muro 1']);
  assert.equal(cert(s).quantities['A/P'], 18);
  assert.equal(pem(s), before);
  // It still counts when another one is certified, until it is taken off.
  put(s, 'A/P', { 1: 9 });
  assert.equal(cert(s).quantities['A/P'], 27);
  put(s, 'A/P', { 4: 0 });
  assert.equal(cert(s).quantities['A/P'], 17);
});

await test('the element says which line it is when its measure changes', async () => {
  const s = await open();
  put(s, 'A/Q', { 1: 5 });
  s.edit({ do: 'lines', id: 'A/Q', lines: item(s, 'A/Q').lines.map((l, i) => (i === 1 ? { ...l, dims: [1, 6, null, null] } : l)) });
  assert.deepEqual(rows(s, 'A/Q').rows.map((r) => [r.at, r.whole, r.quantity]), [[0, 5, 0], [1, 6, 5]]);
});

await test('new codes, deleting and undoing: the lines go with their item', async () => {
  const s = await open();
  put(s, 'A/P', { 1: 10 });
  s.edit({ do: 'code', key: 'A', code: 'C1' });
  assert.deepEqual(Object.keys(cert(s).lines), ['C1/P']);
  s.edit({ do: 'delete', ids: ['C1/P'] });
  assert.equal('lines' in cert(s), false);
  assert.deepEqual(cert(s).quantities, {});
  // Another item is certified in between: the original of the certification is no longer what comes back.
  s.putCertification({ ...cert(s), quantities: { 'C1/S': 3 } }, 1);
  s.undoEdit();
  assert.deepEqual([cert(s).quantities, Object.keys(cert(s).lines)], [{ 'C1/P': 10, 'C1/S': 3 }, ['C1/P']]);
  s.undoEdit();
  assert.deepEqual(Object.keys(cert(s).lines), ['A/P']);
  assert.equal(rows(s, 'A/P').rows[1].quantity, 10);
});

await test('closed: nothing changes it, and its lines keep the item that goes away', async () => {
  const s = await open();
  put(s, 'A/P', { 1: 10 });
  s.putCertification(C.closeCertification(read(s).budget, read(s).amounts, cert(s)), 1);
  const closed = cert(s);
  assert.equal(L.certifyLines(read(s).budget, closed, [{ item: item(s, 'A/P'), rows: new Map([[2, 8]]) }]), closed);
  s.edit({ do: 'delete', ids: ['A/P'] });
  assert.deepEqual(Object.keys(cert(s).lines), ['%-A/P']);
  assert.equal(pem(s), closed.closed.pem);
  assert.deepEqual(C.nextCertified(cert(s)), { quantities: {} });
  s.undoEdit();
  assert.deepEqual(cert(s), closed);
  assert.deepEqual(Object.keys(C.nextCertified(closed).lines), ['A/P'], 'the next one goes on from them');
  s.putCertification(C.reopenCertification(s.getState().certifications, 1), 1);
  assert.deepEqual(Object.keys(cert(s).lines), ['A/P']);
});

await test('the session gives them back, and what is not a line is left out without its quantity', async () => {
  const s = await open();
  put(s, 'A/P', { 1: 10 });
  const kept = structuredClone(s.getState().certifications);
  assert.deepEqual(C.cleanCertifications(kept), s.getState().certifications);
  const bad = (lines) => C.cleanCertifications([{ ...kept[0], lines }])[0];
  for (const lines of [null, [], 'x', { 'A/P': null }, { 'A/P': { rest: 0, rows: [null] } }, { 'A/P': { rest: 0, rows: [{ line: { kind: 'normal' }, quantity: 1 }] } }, { NO: kept[0].lines['A/P'] }]) {
    assert.equal('lines' in bad(lines), false, JSON.stringify(lines));
    assert.equal(bad(lines).quantities['A/P'], 10);
  }
});

await test('from the window: only what changes, and it comes out the same', async () => {
  const s = await open();
  put(s, 'A/Q', { 0: 5 });
  const before = cert(s);
  const next = L.certifyLines(read(s).budget, before, [{ item: item(s, 'A/P'), rows: new Map([[1, 10]]) }]);
  const edit = structuredClone(certificationEdit(before, next, 1));
  assert.deepEqual(Object.keys(edit.lines), ['A/P']);
  assert.deepEqual(applyEdit(before, edit), next);
  assert.deepEqual(applyEdit(next, certificationEdit(next, before, 1)), before);
  const none = L.certifyLines(read(s).budget, before, [{ item: item(s, 'A/Q'), rows: new Map([[0, 0]]) }]);
  assert.deepEqual(applyEdit(before, certificationEdit(before, none, 1)), none);
});

await test('by elements of the model: its lines whole, and what cannot be known is said', async () => {
  const s = await open();
  const { budget, amounts } = read(s);
  const by = (guids, on = true, c = cert(s)) => L.certifyElements({ budget, percentItems: amounts.percentItems }, c, new Set(guids), on);
  const one = by([G(1)]);
  assert.deepEqual([one.lines, one.items, one.several, one.without], [2, 1, 1, 0], 'the wall and its opening; not the line of two elements');
  assert.deepEqual(one.certification.quantities, { 'A/P': 8 });
  const both = by([G(1), G(2), 'nadie']);
  assert.deepEqual([both.lines, both.items, both.several, both.without], [5, 2, 0, 1]);
  assert.deepEqual(both.certification.quantities, { 'A/P': 24, 'A/Q': 5.5 });
  const off = by([G(2)], false, both.certification);
  assert.deepEqual(off.certification.quantities, { 'A/P': 8, 'A/Q': 5.5 });
  assert.equal(by([G(1)], true, one.certification).certification, one.certification, 'twice is once');
});

await test('each element is painted for its own lines', async () => {
  const s = await open();
  put(s, 'A/P', { 1: 10, 2: 8, 4: -2 });
  const { budget, amounts } = read(s);
  const paint = (c) => {
    const elements = [1, 2, 3].map((n) => ({ modelId: 'm', expressId: n, globalId: G(n) }));
    const { fractionByItemId } = C.evaluateCertification(budget, amounts, c);
    const { colorsByModel } = buildCertificationColorScheme({ elements, budget, certifiedFractionByItemId: fractionByItemId, lineFractions: L.elementFractions(budget, c) });
    const colors = colorsByModel.get('m');
    return [1, 2, 3].map((n) => colors.get(n));
  };
  const [first, second, third] = paint(cert(s));
  assert.equal(new Set([first, second, third]).size, 2, 'partial, partial for the other one, and pending');
  put(s, 'A/Q', { 0: 5 });
  const [done, half, pending] = paint(cert(s));
  assert.equal(new Set([done, half, pending]).size, 3);
});

await test('its BC3 has the lines that are certified, and reading it gives them back', async () => {
  const s = await open();
  put(s, 'A/P', { 1: 10, 2: 8 });
  put(s, 'A/Q', { 1: 5 });
  const { budget, amounts } = read(s);
  const out = C.exportCertificationBc3(budget, amounts, cert(s), { budgetName: 'a' });
  const back = readBudget(out.bytes);
  assert.equal(back.value.amounts.pem, pem(s));
  const written = findItem(back.value.budget.root, 'A/P');
  assert.deepEqual(written.lines.map((l) => l.comment), ['Muro 1', 'Muro 2']);
  assert.deepEqual(written.lines[0].guids, [G(1)]);
  const read2 = C.matchCertification(back.value.budget, budget).certification;
  assert.deepEqual(read2.quantities, cert(s).quantities);
  assert.deepEqual(L.linesOf(budget, item(s, 'A/P'), read2).rows.map((r) => r.quantity), [0, 10, 8, 0, 0]);
  // A part of a line, and a part with no line.
  put(s, 'A/P', { 1: 4.5 }, 2);
  const part = readBudget(C.exportCertificationBc3(budget, amounts, cert(s), {}).bytes).value;
  assert.equal(findItem(part.budget.root, 'A/P').quantity, 14.5);
  assert.equal(part.amounts.pem, pem(s));
  const again = (c) => C.matchCertification(readBudget(C.exportCertificationBc3(budget, amounts, c, {}).bytes).value.budget, budget).certification;
  assert.deepEqual([again(cert(s)).quantities['A/P'], again(cert(s)).lines?.['A/P']], [14.5, undefined], 'what has no line cannot be told');
  put(s, 'A/P', {}, 0);
  assert.deepEqual(L.linesOf(budget, item(s, 'A/P'), again(cert(s))).rows.map((r) => r.quantity), [0, 4.5, 8, 0, 0], 'a part is known by its element');
  put(s, 'A/P', {}, 2);
  // With a factor, what has no line cannot go among them: one line says it all, as before.
  put(s, 'A/Q', { 1: 5 }, 1);
  const factored = readBudget(C.exportCertificationBc3(budget, amounts, cert(s), {}).bytes).value;
  assert.equal(findItem(factored.budget.root, 'A/Q').quantity, 6.5);
  assert.equal(factored.amounts.pem, pem(s));
});

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'models/bc3');
for (const name of existsSync(DIR) ? readdirSync(DIR).filter((f) => /\.bc3$/i.test(f)) : []) {
  await test(`real file ${name}: line by line it all comes to the PEM, and its BC3 to what is certified`, () => {
    const result = readBudget(readFileSync(path.join(DIR, name)));
    if (!result.ok || result.value.budget.kind === 'priceBank') return;
    const { budget, amounts } = result.value;
    const items = leavesOf(budget.root).filter((i) => !amounts.percentItems.has(i.id));
    const start = { number: 1, date: '2026-10-31', quantities: Object.fromEntries(items.filter((i) => !L.hasLines(i, budget)).concat(leavesOf(budget.root).filter((i) => amounts.percentItems.has(i.id))).map((i) => [i.id, i.quantity])) };
    const all = (pick) => items.filter((i) => L.hasLines(i, budget)).map((i) => ({ item: i, rows: new Map(L.linesOf(budget, i, null).rows.flatMap((r, n) => (pick(n) ? [[n, r.whole]] : []))) }));
    const whole = L.certifyLines(budget, start, all(() => true));
    assert.equal(C.certifiedPem(budget, amounts, whole), amounts.pem);
    const half = L.certifyLines(budget, start, all((n) => n % 2 === 0));
    // One after another is the same as all at once.
    const odd = L.certifyLines(budget, L.certifyLines(budget, start, all((n) => n % 4 === 0)), all((n) => n % 4 === 2));
    assert.deepEqual(odd.quantities, half.quantities);
    const back = readBudget(C.exportCertificationBc3(budget, amounts, half, {}).bytes).value;
    assert.ok(Math.abs(back.amounts.pem - C.certifiedPem(budget, amounts, half)) < 0.02 * (items.length + 1), `${back.amounts.pem}`);
  });
}
console.log(`t262: ${passed} passed`);
