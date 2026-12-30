// Budget items and elements of the model (docs/21, B6): shares, costs and how they are found.
// Run: node --experimental-strip-types test/t232-cost-links-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { findItem } = await import('../src/domain/cost/budgetRows.ts');
const { codesOf, costLinks, itemsOfElement } = await import('../src/domain/cost/costLinks.ts');
const { createElementIndex, elementsOfItem, indexElements, itemColors } = await import('../src/ui/viewer/budgetElements.ts');

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(REPO, 'test/fixtures/generated');
const PKG = process.env.GUBIM_KERNEL_PKG ?? path.join(REPO, 'src/infrastructure/kernel/pkg');
const near = (a, b, what = '') => assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a}, expected ${b}`);
const linksOf = (bytes) => {
  const { value } = readBudget(bytes);
  return { ...value, links: costLinks(value.budget, value.amounts) };
};
const text = (s) => linksOf(new Uint8Array(Buffer.from(`~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||r|0|${s}`, 'latin1')));

const api = await import(pathToFileURL(path.join(PKG, 'wasm_api.js')).href);
api.initSync({ module: readFileSync(path.join(PKG, 'wasm_api_bg.wasm')) });
const snapshotsOf = (file) => {
  const model = new api.Model(new Uint8Array(readFileSync(file)));
  const snapshots = JSON.parse(model.elementSnapshotsJson());
  model.free();
  return snapshots;
};
const snapshots = snapshotsOf(path.join(DIR, 'building-5d.ifc'));
const example = linksOf(new Uint8Array(readFileSync(path.join(DIR, 'building-5d.bc3'))));
const expected = JSON.parse(readFileSync(path.join(DIR, 'building-5d.expected.json'), 'utf8'));
const item = (id, from = example) => findItem(from.budget.root, id);

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

await test('example: the elements add up to the linked money, item by item', () => {
  const perItem = {};
  let all = 0;
  for (const shares of example.links.byGuid.values()) {
    for (const { item: { code }, amount } of shares) {
      perItem[code] = (perItem[code] ?? 0) + amount;
      all += amount;
    }
  }
  near(all, Number(expected.linked), 'linked');
  for (const [code, want] of Object.entries(expected.items)) {
    if (want.guids === 0) assert.equal(perItem[code], undefined);
    else near(perItem[code], Number(want.amount), code);
    assert.equal(example.links.guids.get(item(`${code.slice(0, 2)}/${code}`).id)?.length ?? 0, want.guids, code);
  }
});

await test('example: every element is found in the model, by item, chapter and whole budget', () => {
  const models = new Map([['m', indexElements(snapshots)]]);
  const found = (id) => elementsOfItem(item(id), example.links, models);
  for (const [code, want] of Object.entries(expected.items)) {
    const { found: n, missing, byProperty } = found(`${code.slice(0, 2)}/${code}`);
    assert.deepEqual([n, missing, byProperty], [want.guids, 0, false], code);
  }
  assert.equal(found('03').found, 8, 'two items of the same walls count them once');
  assert.equal(found('').found, new Set([...example.links.guids.values()].flat()).size);
  const colors = itemColors(found('01/01.01'), 'x');
  assert.deepEqual([colors.legend[0].count, colors.colorsByModel.get('m').size], [6, 6]);
});

await test('shares: by what each line measures, with deductions, factor and lines without element', () => {
  const b = text('~D|R##|A\\1\\20\\|~C|A|m|a|10|~M|R##\\A|1\\|10|\\w#0Element00000000000001\\1\\6\\\\\\\\d#0Element00000000000001\\-1\\2\\\\\\\\w#0Element00000000000002\\1\\4\\\\\\\\free\\1\\2\\\\\\|');
  assert.equal(b.budget.root.children[0].quantity, 10);
  assert.deepEqual(b.links.byGuid.get('0Element00000000000001').map((s) => [s.quantity, s.amount]), [[4, 40]]);
  assert.deepEqual(b.links.byGuid.get('0Element00000000000002').map((s) => [s.quantity, s.amount]), [[4, 40]]);
  const several = text('~D|R##|A\\1\\6\\|~C|A|u|a|10|~M|R##\\A|1\\|6|\\w#0Element00000000000001#0Element00000000000002#0Element00000000000003#0Element00000000000001\\3\\2\\\\\\|');
  assert.deepEqual(several.links.guids.get('A'), ['0Element00000000000001', '0Element00000000000002', '0Element00000000000003']);
  assert.deepEqual(several.links.byGuid.get('0Element00000000000001').map((s) => [s.quantity, s.amount]), [[2, 20]]);
  const waste = text('~D|R##|A\\1.1\\11\\|~C|A|m|a|10|~M|R##\\A|1\\|10|\\w#0Element00000000000001\\1\\10\\\\\\|');
  near(waste.links.byGuid.get('0Element00000000000001')[0].amount, waste.amounts.pem, 'the factor is part of the cost');
  const nothing = text('~D|R##|A\\1\\0\\|~C|A|m|a|10|~M|R##\\A|1\\|0|\\w#0Element00000000000001\\1\\5\\\\\\\\w#0Element00000000000002\\-1\\5\\\\\\|');
  assert.deepEqual(nothing.links.byGuid.get('0Element00000000000001').map((s) => s.amount), [null], 'nothing to share out');
});

await test('property: names the items of an element, and finds them when the GUIDs changed', () => {
  assert.deepEqual(codesOf(' 01.01, 02.01 ,,01.01'), ['01.01', '02.01']);
  const wall = [...example.links.byGuid].find(([, shares]) => shares.length === 2);
  assert.deepEqual(itemsOfElement(example.links, wall[0], ['03.01', '03.02']).map((s) => s.amount === null), [false, false]);
  assert.deepEqual(itemsOfElement(example.links, 'other', ['03.01', 'none']).map((s) => [s.item.code, s.amount]), [['03.01', null]]);
  assert.deepEqual(itemsOfElement(example.links, undefined, []), []);

  const again = new Map([['m', indexElements(snapshots.map((s) => ({ ...s, globalId: `x${s.globalId}` })))]]);
  const walls = elementsOfItem(item('03/03.01'), example.links, again);
  assert.deepEqual([walls.found, walls.missing, walls.byProperty], [8, 8, true]);
  const columns = elementsOfItem(item('02/02.01'), example.links, again);
  assert.deepEqual([columns.found, columns.missing, columns.byProperty], [0, 12, false], 'these have no property');
  const none = elementsOfItem(item('04/04.02'), example.links, again);
  assert.deepEqual([none.found, none.missing], [0, 0]);
});

await test('models: the last one has a repeated GUID, and each is indexed once per load', async () => {
  const one = indexElements(snapshots);
  const both = elementsOfItem(item('01/01.01'), example.links, new Map([['a', one], ['b', one]]));
  assert.deepEqual([Object.keys(both.matches), both.found], [['b'], 6]);

  let calls = 0;
  let fail = true;
  const index = createElementIndex({
    getElementSnapshots: async () => {
      calls++;
      if (fail) throw new Error('closed');
      return snapshots;
    }
  });
  const tree = {};
  await assert.rejects(index([{ id: 'a', tree }]));
  fail = false;
  await Promise.all([index([{ id: 'a', tree }]), index([{ id: 'a', tree }])]);
  assert.equal(calls, 2, 'after a failure it is read again, and once for both');
  await index([{ id: 'a', tree: {} }]);
  assert.equal(calls, 3, 'loaded again');
  await index([]);
  await index([{ id: 'a', tree }]);
  assert.equal(calls, 4, 'closed and opened');
});

const REAL = path.join(REPO, 'test/models/bc3');
const realIfc = existsSync(REAL) ? readdirSync(REAL).find((f) => /\.ifc$/i.test(f)) : undefined;
await test(`real pair: its elements are found${realIfc ? '' : ' (skipped: not on this computer)'}`, () => {
  if (!realIfc) return;
  const real = linksOf(new Uint8Array(readFileSync(path.join(REAL, 'first.bc3'))));
  const models = new Map([['m', indexElements(snapshotsOf(path.join(REAL, realIfc)))]]);
  const { found, missing } = elementsOfItem(real.budget.root, real.links, models);
  console.log(`      ${found} found, ${missing} missing`);
  assert.ok(found > 0 && missing === 0);
});

console.log(`t232: ${passed} passed`);
