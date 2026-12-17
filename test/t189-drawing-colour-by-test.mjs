// Unit & WASM integration tests for drawings coloured by an IFC property:
// - buildDrawingColouring shares the 3D view's labels and palette, one group per label
// - wireColouring / wireElementGroups: what the kernels receive
// - withDrawingColouring: every drawing a wrapped kernel generates is coloured, other calls untouched
// - WASM: a coloured element lands on its label's layer, coloured in SVG and DXF; hidden stays grey
// Run: node --experimental-strip-types test/t189-drawing-colour-by-test.mjs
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
          if (existsSync(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
      throw err;
    }
  }
});

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = path.join(REPO, 'src/infrastructure/kernel/pkg');
const { initSync, Model, Sheet } = await import(pathToFileURL(path.join(pkg, 'wasm_api.js')).href);
initSync({ module: readFileSync(path.join(pkg, 'wasm_api_bg.wasm')) });

const { buildColorScheme, buildDrawingColouring, categoryColor, CATEGORY_PALETTE, FALLBACK_HEX } = await import(
  '../src/ui/viewer/colorByProperty.ts'
);
const { wireColouring, wireElementGroups, drawingRequest } = await import(
  '../src/infrastructure/kernel/drawingRequest.ts'
);
const { withDrawingColouring } = await import('../src/ui/viewer/colouredKernel.ts');

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
};

const element = (modelId, expressId, ifcClass) => ({
  modelId,
  modelName: `${modelId}.ifc`,
  expressId,
  ifcClass,
  name: '',
  storey: ''
});

const elements = [
  element('a', 10, 'IfcBeam'),
  element('a', 11, 'IfcColumn'),
  element('a', 12, 'IfcBeam'),
  element('b', 10, 'IfcSlab')
];

await test('drawing colouring matches the 3D scheme, one group per label', () => {
  const colouring = buildDrawingColouring(elements, 'class');
  assert.ok(colouring);
  assert.deepEqual(
    colouring.groups.map((g) => g.label),
    ['IfcBeam', 'IfcColumn', 'IfcSlab']
  );
  const scheme = buildColorScheme(elements, 'class');
  assert.deepEqual(
    colouring.groups.map((g) => g.hex),
    scheme.legend.map((item) => item.hex)
  );
  assert.equal(colouring.elementGroups.get('a').get(10), 0);
  assert.equal(colouring.elementGroups.get('a').get(11), 1);
  assert.equal(colouring.elementGroups.get('a').get(12), 0);
  assert.equal(colouring.elementGroups.get('b').get(10), 2);
});

await test('past the 12 palette colours every category gets a new, distinct colour', () => {
  for (let i = 0; i < CATEGORY_PALETTE.length; i++) assert.equal(categoryColor(i), CATEGORY_PALETTE[i]);
  const colours = Array.from({ length: 300 }, (_, i) => categoryColor(i));
  assert.equal(new Set(colours).size, 300, 'no colour repeats within 300 categories');
  assert.ok(colours.every((hex) => /^#[0-9a-f]{6}$/.test(hex)));
  assert.ok(!colours.includes(FALLBACK_HEX));
  // The first 24 are as far apart as the 12 hand-picked ones are from each other.
  const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const gap = (n) => {
    let min = Infinity;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        min = Math.min(min, Math.hypot(...rgb(colours[i]).map((v, k) => v - rgb(colours[j])[k])));
      }
    }
    return min;
  };
  assert.ok(gap(24) >= gap(12) - 1e-9, `first 24: ${gap(24)} vs palette ${gap(12)}`);
  assert.equal(categoryColor(40), categoryColor(40), 'deterministic');

  const many = Array.from({ length: 20 }, (_, i) => element('a', i + 1, `IfcClass${String(i).padStart(2, '0')}`));
  const legend = buildColorScheme(many, 'class').legend;
  assert.equal(new Set(legend.map((item) => item.hex)).size, 20, 'the 3D legend has 20 colours');
});

await test('no mode or no property name is a plain drawing', () => {
  assert.equal(buildDrawingColouring(elements, 'none'), undefined);
  assert.equal(buildDrawingColouring(elements, 'property', '  '), undefined);
  assert.equal(buildDrawingColouring([], 'class'), undefined);
});

await test('the wire carries labels, 0xRRGGBB colours and flat element pairs', () => {
  const colouring = {
    groups: [
      { label: 'IfcBeam', hex: '#f97316' },
      { label: 'Bad', hex: 'red' }
    ],
    elementGroups: new Map([['a', new Map([[10, 0], [11, 1], [12, 7]])]])
  };
  assert.deepEqual(wireColouring(colouring), { labels: ['IfcBeam', 'Bad'], colours: [0xf97316, 0] });
  assert.deepEqual(Array.from(wireElementGroups(colouring, 'a')), [10, 0, 11, 1]);
  assert.deepEqual(Array.from(wireElementGroups(colouring, 'other')), []);
  assert.deepEqual(wireColouring(undefined), { labels: [], colours: [] });
});

await test('a wrapped kernel colours every drawing and leaves other calls alone', async () => {
  const seen = [];
  const kernel = {
    count: 0,
    async generateDrawing(ids, options) {
      seen.push(options.colouring);
      return { drawingId: 'd', frame: options.frame, diagnostics: [] };
    },
    bump() {
      this.count++;
      return this.count;
    }
  };
  const colouring = buildDrawingColouring(elements, 'class');
  const wrapped = withDrawingColouring(kernel, colouring);
  await wrapped.generateDrawing(['a'], { cut: { kind: 'plan', elevation: 0 }, frame: { kind: 'project' } });
  assert.equal(seen[0], colouring);
  assert.equal(wrapped.bump(), 1);
  assert.equal(kernel.count, 1, 'state stays on the real kernel');
  assert.equal(withDrawingColouring(kernel, undefined), kernel);
});

await test('WASM: the wall is drawn on its label layer, coloured in SVG and DXF', () => {
  const model = new Model(readFileSync(path.join(REPO, 'public/samples/SimpleWall.ifc')));
  const options = {
    cut: { kind: 'plan', elevation: 1 },
    frame: { kind: 'project' },
    includeProjection: true,
    includeHiddenLines: true,
    includeHatching: true
  };
  const colouring = {
    groups: [{ label: 'Walls by class', hex: '#14b8a6' }],
    // #219 is the sample's IfcWallStandardCase.
    elementGroups: new Map([['m', new Map([[219, 0]])]])
  };
  const { labels, colours } = wireColouring(colouring);
  const request = new Float64Array(drawingRequest(options));
  const sheet = new Sheet(request, labels, new Uint32Array(colours));
  model.startDrawing(request, labels, new Uint32Array(colours), wireElementGroups(colouring, 'm'));
  for (let chunk = model.nextDrawingChunk(50_000); chunk; chunk = model.nextDrawingChunk(50_000)) {
    sheet.addChunk(0, chunk);
  }
  model.finishDrawing();
  sheet.generate();

  const svg = new TextDecoder().decode(sheet.export(true, 1, true, true, undefined));
  assert.match(svg, /stroke="#14b8a6"/);
  const dxf = new TextDecoder().decode(sheet.export(false, 1, true, true, undefined));
  // R12 layer names have no spaces. The colour is an index of its own, never the plain 7, and
  // the door frame keeps its plain material layer.
  const entry = /LAYER\r\n2\r\nWalls_by_class\r\n70\r\n0\r\n62\r\n(\d+)\r\n/.exec(dxf);
  assert.ok(entry, 'the label is a layer');
  assert.notEqual(Number(entry[1]), 7);
  assert.match(dxf, /LAYER\r\n2\r\nDoor_-_Frame\r\n70\r\n0\r\n62\r\n7\r\n/);

  // A group past the labels is refused, never half-applied.
  assert.throws(() =>
    model.startDrawing(request, labels, new Uint32Array(colours), new Uint32Array([219, 4]))
  );
  model.free();
  sheet.free();
});

console.log(`\n${passed} tests passed`);
