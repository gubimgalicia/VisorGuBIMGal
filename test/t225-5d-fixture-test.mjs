// The 5D example (test/fixtures/generated/building-5d.*): model, budget and plan must agree with each
// other and with what the kernel, the QTO code and the scheduling engine make of them.
// Run: node --experimental-strip-types test/t225-5d-fixture-test.mjs
// GUBIM_KERNEL_PKG=<folder> uses a kernel built elsewhere, such as in another worktree.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(REPO, 'test/fixtures/generated');
const PKG = process.env.GUBIM_KERNEL_PKG ?? path.join(REPO, 'src/infrastructure/kernel/pkg');
const read = (name) => readFileSync(path.join(DIR, name));
const json = (name) => JSON.parse(read(name).toString('utf8'));

const { resolveElementQuantitiesDetailed } = await import('../src/ui/viewer/elementQuantities.ts');
const { parseScheduleJson } = await import('../src/domain/schedule4d/exchange.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');

const expected = json('building-5d.expected.json');
const near = (a, b, what, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a}, expected ${b}`);

/** Only enough of the format to check the file. The app's own reader comes with B1 of docs/21. */
const records = new TextDecoder('windows-1252')
  .decode(read('building-5d.bc3'))
  .split('~')
  .slice(1)
  .map((r) => r.split('|'));
const ofKind = (kind) => records.filter((r) => r[0] === kind);
const bare = (code) => code.replace(/#+$/, '');
const prices = new Map(ofKind('C').map((r) => [bare(r[1]), Number(r[4])]));
const measured = new Map(
  ofKind('M').map((r) => {
    const cells = r[4].split('\\');
    const lines = [];
    for (let i = 0; i + 5 < cells.length; i += 6) {
      const [comment, ...guids] = cells[i + 1].split('#');
      lines.push({ comment, guids, dims: cells.slice(i + 2, i + 6).filter((d) => d.trim() !== '').map(Number) });
    }
    return [r[1].split('\\')[1], { total: Number(r[3]), lines }];
  })
);

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

await test('the files are the ones that the generator writes', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gubim-5d-'));
  try {
    execFileSync(process.execPath, [path.join(DIR, 'building-5d.mjs'), dir]);
    for (const ext of ['ifc', 'bc3', 'plan.json', 'expected.json']) {
      // Git may have changed the line endings.
      const text = (file) => readFileSync(file, 'latin1').replace(/\r\n/g, '\n');
      assert.equal(text(path.join(DIR, `building-5d.${ext}`)), text(path.join(dir, `building-5d.${ext}`)), ext);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

await test('budget: lines, totals, breakdown and chapters add up', () => {
  assert.equal(measured.size, 8);
  for (const [code, { total, lines }] of measured) {
    near(lines.reduce((sum, l) => sum + l.dims.reduce((a, b) => a * b, 1), 0), total, `~M ${code}`);
    assert.equal(total, Number(expected.items[code].quantity), code);
    for (const l of lines) if (l.guids.length > 0) assert.equal(l.guids.length, l.dims[0], 'as many GUIDs as units');
  }
  const children = new Map(ofKind('D').map((r) => [bare(r[1]), r[2].split('\\')]));
  let pem = 0;
  for (const [chapter, amount] of Object.entries(expected.chapters)) {
    const cells = children.get(chapter);
    let total = 0;
    for (let i = 0; i + 2 < cells.length; i += 3) {
      assert.equal(Number(cells[i + 2]), measured.get(cells[i]).total, `yield of ${cells[i]} in ~D and ~M`);
      total += Number(expected.items[cells[i]].amount);
    }
    near(total, Number(amount), chapter);
    near(prices.get(chapter), total, `~C ${chapter}`);
    pem += total;
  }
  near(pem, Number(expected.pem), 'PEM');
  near(prices.get('EDIF5D'), pem, 'price of the root');
  near(Number(expected.linked) + Number(expected.unlinked), pem, 'linked and unlinked');
});

const api = await import(pathToFileURL(path.join(PKG, 'wasm_api.js')).href);
api.initSync({ module: readFileSync(path.join(PKG, 'wasm_api_bg.wasm')) });
const model = new api.Model(new Uint8Array(read('building-5d.ifc')));
const ifc = read('building-5d.ifc').toString('latin1');
const byGuid = new Map(
  Object.keys(expected.elements).map((guid) => {
    const at = ifc.indexOf(`('${guid}'`);
    const id = Number(ifc.slice(ifc.lastIndexOf('#', at) + 1, ifc.lastIndexOf('=', at)));
    const view = model.elementMesh(id);
    const mesh = view && { positions: view.takePositions(), indices: view.takeIndices(), edges: view.takeEdges() };
    view?.free();
    return [guid, { id, mesh, details: JSON.parse(model.elementDetailsJson(id)) }];
  })
);
const quantitiesOf = (guid) => resolveElementQuantitiesDetailed(byGuid.get(guid).details, byGuid.get(guid).mesh);

await test('model: every element has its shape, volume and GUID', () => {
  assert.equal(byGuid.size, 36);
  for (const [guid, want] of Object.entries(expected.elements)) {
    const q = quantitiesOf(guid);
    assert.equal(byGuid.get(guid).details.globalId, guid);
    assert.ok(q.meshClosed, `${want.name}: closed`);
    near(q.meshVolume, want.volume, `${want.name}: volume`, 1e-4);
    assert.ok(['ok', 'mesh-only'].includes(q.qaStatus), `${want.name}: ${q.qaStatus}`);
  }
});

await test('budget and model: every GUID exists, and only the planted difference shows', () => {
  const measure = { m3: 'volume', m2: 'usableArea' };
  const differ = {};
  for (const [code, { total, lines }] of measured) {
    for (const l of lines) for (const g of l.guids) assert.ok(byGuid.has(g), `${l.comment}: ${g}`);
    const field = measure[expected.items[code].unit];
    // The plaster goes on both faces of the wall.
    const faces = code === '03.02' ? 2 : 1;
    if (!field) continue;
    const inModel = lines.reduce((sum, l) => sum + quantitiesOf(l.guids[0])[field] * faces, 0);
    if (Math.abs(inModel - total) > 1e-3) differ[code] = { budget: total.toFixed(3), model: inModel.toFixed(3) };
  }
  assert.deepEqual(differ, expected.modelDiffers);
});

await test('model: the BC3 property and the weights reach the app', () => {
  const property = (guid, name) =>
    byGuid.get(guid).details.propertySets.flatMap((s) => s.properties).find((p) => p.name === name);
  const guidOf = (name) => Object.entries(expected.elements).find(([, e]) => e.name === name)[0];
  assert.equal(property(guidOf('Muro PB-1'), 'BC3').value, '03.02,03.01');
  assert.equal(property(guidOf('Pilar PB-1'), 'BC3'), undefined);
  const weight = property(guidOf('Parrilla Z1'), 'NetWeight');
  assert.equal(weight.value, 45);
  assert.equal(weight.kind, 'quantity');
  assert.equal(weight.unit, 'kg');
});

await test('plan: the engine gives the expected dates, and no element is in two tasks', () => {
  const { steps } = resolveScheduleDates(parseScheduleJson(read('building-5d.plan.json').toString('utf8'))).schedule;
  const seen = new Set();
  for (const step of steps) {
    const want = expected.tasks[step.id];
    assert.deepEqual([step.start_date, step.end_date], [want.start_date, want.end_date], step.id);
    for (const g of step.ifc_guids) {
      assert.ok(!seen.has(g) && byGuid.has(g), g);
      seen.add(g);
    }
  }
  assert.equal(seen.size, byGuid.size);
});

model.free();
console.log(`t225: ${passed} passed`);
