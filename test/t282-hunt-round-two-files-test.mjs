// What the second round of the bug hunt found in files: plans, spreadsheets and attachments.
// Run: node --experimental-strip-types test/t282-hunt-round-two-files-test.mjs
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const load = (name) => import(`../src/domain/${name}.ts`);
const dxf = await load('cost/dxfPlanReader');
const pdf = await load('cost/pdfPlanReader');
const { planApplyToBudget } = await load('cost/planMeasure');
const { readBudget } = await load('cost/readBudget');
const { prepareReportAttachments } = await load('cost/itemAttachments');
const sheets = await load('cost/spreadsheetBudget');
const { readXlsxTable } = await load('spreadsheet/xlsxReader');
const { writeXlsxWorkbook } = await load('spreadsheet/xlsxWriter');
const { readZip, writeZip } = await load('archive/zipArchive');

let passed = 0;
const failed = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed.push(name);
    console.log(`  FAIL  ${name}\n${err.message}`);
  }
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const near = (real, expected, note) => assert.ok(Math.abs(real - expected) < 1e-3 * Math.max(1, Math.abs(expected)), `${note ?? ''} ${real} is not ${expected}`);

// ---- PDF
const pdfOf = (contents, { length, page = '', objects = [] } = {}) => {
  const parts = [latin(`%PDF-1.4\n2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 500 300]/Contents 4 0 R${page}>>\nendobj\n`)];
  for (const [id, dict, data] of [[4, '/Filter/FlateDecode', contents], ...objects]) {
    parts.push(latin(`${id} 0 obj\n<<${dict}/Length ${(id === 4 && length) || data.length}>>\nstream\n`), data, latin('\nendstream\nendobj\n'));
  }
  return Uint8Array.from(Buffer.concat([...parts, latin('9 0 obj\n77\nendobj\n%%EOF')]));
};
const deflate = (data) => Uint8Array.from(zlib.deflateSync(Buffer.from(data)));
const pageOf = async (bytes) => (await pdf.parsePdfPlan(bytes)).pages[0];
const withImage = async (dict, data, matrix = '400 0 0 300 0 0', page = '') =>
  pageOf(pdfOf(deflate(`q ${matrix} cm /I Do Q`), { page: `/Resources<</XObject<</I 5 0 R>>>>${page}`, objects: [[5, `/Subtype/Image/Filter/FlateDecode${dict}`, deflate(data)]] }));

await test('R2-A02 a PDF whose data ends like a line break keeps its drawing', async () => {
  let tried = 0;
  for (let n = 0; tried < 6; n++) {
    const data = deflate(`0 0 m ${n} 100 l S % ${'x'.repeat(n % 97)}${String.fromCharCode(65 + (n % 50))}`);
    if (![0x0a, 0x0d].includes(data.at(-1))) continue;
    tried++;
    assert.equal((await pageOf(pdfOf(data))).entities.length, 1, `case ${n}`);
  }
  const usual = deflate('0 0 m 10 10 l S');
  assert.equal((await pageOf(pdfOf(usual, { length: '9999' }))).entities.length, 1, 'a wrong length');
  assert.equal((await pageOf(pdfOf(usual, { length: '9 0 R' }))).entities.length, 1, 'a length in another object that is wrong');
  assert.ok((await pageOf(pdfOf(latin('this is not compressed')))).warnings.includes('unreadableStream'));
});

await test('R2-A10 images of a PDF are read, or there is a warning', async () => {
  const gray = '/Width 8/Height 2/ColorSpace/DeviceGray/BitsPerComponent';
  const one = await withImage(`${gray} 1`, [0b10100000, 0xff]);
  assert.deepEqual([0, 1, 2, 3].map((x) => one.images[0]?.bytes[x * 4]), [255, 0, 255, 0]);
  const inverted = await withImage(`${gray} 1/Decode[1 0]`, [0b10100000, 0xff]);
  assert.deepEqual([0, 1].map((x) => inverted.images[0].bytes[x * 4]), [0, 255]);
  // Rows said by the one above, and by the pixel on the left.
  const rows = await withImage('/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/DecodeParms<</Predictor 15/Colors 3/Columns 2>>', [1, 10, 20, 30, 1, 1, 1, 2, 5, 5, 5, 5, 5, 5]);
  assert.deepEqual([...rows.images[0].bytes], [10, 20, 30, 255, 11, 21, 31, 255, 15, 25, 35, 255, 16, 26, 36, 255]);
  const indexed = await withImage('/Width 8/Height 8/ColorSpace[/Indexed/DeviceRGB 1 <000000FFFFFF>]/BitsPerComponent 8', new Array(64).fill(1));
  assert.deepEqual([indexed.images.length, indexed.warnings], [0, ['unsupportedImageCodec']]);
});

await test('R2-A18 a turned image and a turned page are seen as the document has them', async () => {
  const dict = '/Width 4/Height 2/ColorSpace/DeviceGray/BitsPerComponent 8';
  const at = ({ transform: [a, b, c, d, e, f] }, x, y) => [a * x + c * y + e, b * x + d * y + f].map((v) => Math.round(v * 1e6) / 1e6 + 0);
  const straight = pdf.imageOnCanvas((await withImage(dict, new Array(8).fill(0))).images[0]);
  assert.deepEqual([straight.width, straight.height, at(straight, 0, 0), at(straight, 4, 2)], [4, 2, [0, 0], [4, 2]]);
  // A quarter turn to the left: the top left corner of the image is at the bottom left.
  const page = await withImage(dict, new Array(8).fill(0), '0 200 -100 0 100 0');
  const { x, y, width, height } = page.images[0];
  assert.deepEqual([x, y, width, height], [0, 0, 100, 200]);
  const turned = pdf.imageOnCanvas(page.images[0]);
  assert.deepEqual([turned.width, turned.height, at(turned, 0, 0), at(turned, 4, 0)], [2, 4, [0, 4], [0, 0]]);
  const sideways = await pageOf(pdfOf(deflate('0 0 m 500 0 l S'), { page: '/Rotate 90' }));
  assert.deepEqual([sideways.widthPt, sideways.heightPt], [300, 500]);
  assert.deepEqual(sideways.entities[0].points.map((p) => [p.x, p.y]), [[0, 500], [0, 0]]);
});

// ---- DXF
const d = (...pairs) => pairs.join('\n');
const section = (name, ...body) => d(0, 'SECTION', 2, name, ...body, 0, 'ENDSEC');
const line = (x1, y1, x2, y2, ...more) => d(0, 'LINE', 8, '0', ...more, 10, x1, 20, y1, 11, x2, 21, y2);
const block = (name, ...body) => d(0, 'BLOCK', 2, name, 10, 0, 20, 0, ...body, 0, 'ENDBLK');
const insert = (name, ...more) => d(0, 'INSERT', 8, '0', 2, name, ...more);
const drawing = (...sections) => dxf.parseDxfPlan(d(...sections, 0, 'EOF'));
const points = (e) => e.points.map((p) => [p.x, p.y].map((v) => Math.round(v * 1e6) / 1e6 + 0));

await test('R2-A08 a turned block inside a mirrored or stretched one', () => {
  const nested = (...outer) => drawing(section('BLOCKS', block('C', line(0, 0, 2, 0)), block('P', insert('C', 10, 1, 20, 0, 50, 90))), section('ENTITIES', insert('P', 10, 0, 20, 0, ...outer))).entities[0];
  assert.deepEqual(points(nested(41, -1, 42, 1)), [[-1, 0], [-1, 2]]);
  const stretched = nested(41, 3, 42, 1);
  assert.deepEqual(points(stretched), [[3, 0], [3, 2]]);
  near(stretched.length, 2);
  // Turned, mirrored and five times bigger: the area does not depend on how.
  const square = d(0, 'LWPOLYLINE', 8, '0', 90, 4, 70, 1, 10, 0, 20, 0, 10, 2, 20, 0, 10, 2, 20, 3, 10, 0, 20, 3);
  const [e] = drawing(section('BLOCKS', block('C', square), block('P', insert('C', 10, 1, 20, 0, 50, 30))), section('ENTITIES', insert('P', 10, 7, 20, 0, 41, -5, 42, 5, 50, 45))).entities;
  near(e.area, 150);
  near(e.length, 50);
});

await test('R2-A09 what is drawn on the sheets is not mixed with the model', () => {
  const mixed = drawing(section('ENTITIES', line(0, 0, 5, 0), line(0, 0, 420, 0, 67, 1)));
  assert.deepEqual([mixed.entities.length, mixed.bounds.maxX, mixed.warnings], [1, 5, ['paperSpace']]);
  assert.equal(drawing(section('ENTITIES', line(0, 0, 420, 0, 67, 1))).entities.length, 1);
});

await test('R2-A10 arrays of blocks and curves', () => {
  const array = drawing(section('BLOCKS', block('C', line(0, 0, 2, 0))), section('ENTITIES', insert('C', 10, 0, 20, 0, 70, 3, 71, 2, 44, 5, 45, 10, 50, 90))).entities;
  assert.deepEqual(array.map((e) => points(e)[0]), [[0, 0], [0, 5], [0, 10], [-10, 0], [-10, 5], [-10, 10]]);
  // A quarter of a circle of radius 1, by its weights.
  const w = Math.SQRT1_2;
  const arc = drawing(section('ENTITIES', d(0, 'SPLINE', 8, '0', 70, 4, 71, 2, ...[0, 0, 0, 1, 1, 1].flatMap((k) => [40, k]), 41, 1, 41, w, 41, 1, 10, 1, 20, 0, 10, 1, 20, 1, 10, 0, 20, 1))).entities[0];
  near(arc.length, Math.PI / 2);
  for (const p of arc.points) near(Math.hypot(p.x, p.y), 1);
  const lost = drawing(section('ENTITIES', line(0, 0, 1, 0), d(0, 'SPLINE', 8, '0', 70, 8, 71, 3, 11, 0, 21, 0, 11, 1, 21, 1), d(0, 'MLINE', 8, '0')));
  assert.deepEqual([lost.entities.length, lost.warnings, lost.missingKinds], [1, ['missing'], ['SPLINE', 'MLINE']]);
});

await test('R2-A11, A12, A13 control points, planes that look down and old code pages', () => {
  const vertex = (x, y, flags) => d(0, 'VERTEX', 8, '0', 10, x, 20, y, 70, flags);
  const curve = drawing(section('ENTITIES', d(0, 'POLYLINE', 8, '0', 66, 1, 70, 4), vertex(0, 0, 16), vertex(5, 50, 16), vertex(0, 0, 8), vertex(10, 0, 8), d(0, 'SEQEND')));
  assert.equal(curve.entities[0].length, 10);
  const down = drawing(section('ENTITIES', d(0, 'LWPOLYLINE', 8, '0', 90, 2, 70, 0, 10, 1, 20, 0, 10, 3, 20, 0, 210, 0, 220, 0, 230, -1), line(1, 0, 3, 0, 230, -1)));
  assert.deepEqual(down.entities.map(points), [[[-1, 0], [-3, 0]], [[1, 0], [3, 0]]]);
  const text = d(section('HEADER', 9, '$DWGCODEPAGE', 3, 'ANSI_1252'), section('ENTITIES', d(0, 'LINE', 8, 'Albañilería', 10, 0, 20, 0, 11, 1, 21, 0)), 0, 'EOF');
  for (const bytes of [latin(text), new TextEncoder().encode(text)]) assert.equal(dxf.parseDxfPlan(dxf.decodeDxf(bytes)).entities[0].layer, 'Albañilería');
  assert.equal(drawing(section('ENTITIES', d(0, 'LINE', 8, 'Ba\\U+00F1o', 10, 0, 20, 0, 11, 1, 21, 0))).entities[0].layer, 'Baño');
});

// ---- budget
const budgetOf = (code, measurement = '') => {
  const found = readBudget(latin(`~V|x|FIEBDC-3/2020|p||ANSI||2|~K|2\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|~C|R##||O||~D|R##|${code}\\1\\100\\|~C|${code}|m|a|10|${measurement}`));
  assert.ok(found.ok);
  return found.value;
};

await test('R2-A06 a quantity by hand with only a note is replaced with a warning', () => {
  const read = budgetOf('A', '~M|R##\\A|1|100|\\nota\\\\\\\\\\|');
  const measured = { id: '1', kind: 'length', label: 'x', targetItemId: read.budget.root.children[0].id, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], sign: 1, multiplier: 1 };
  const [item] = planApplyToBudget(read, [measured], { metersPerUnit: 1, source: 'calibrated' }, 'p').items;
  assert.deepEqual([item.beforeQuantity, item.afterQuantity, item.replacedManualQuantity], [100, 5, true]);
});

await test('R2-A16 a code such as "constructor" may have attachments', async () => {
  const { budget } = budgetOf('constructor');
  const found = await prepareReportAttachments({ ...budget, extras: { ...budget.extras, attachments: { constructor: [{ id: 'f', name: 'a.pdf', kind: 'file', mimeType: 'application/pdf', size: 3, caption: '', includeInReport: true }] } } });
  assert.equal(found.constructor.files[0].name, 'a.pdf');
  assert.deepEqual(Object.keys(found), ['constructor']);
});

// ---- spreadsheets
const text = (value) => ({ inner: `<is><t xml:space="preserve">${value}</t></is>`, type: 'inlineStr' });
const HEAD = ['Código', 'Ud', 'Resumen', 'Texto', 'Cantidad', 'Precio', 'Importe', 'GUID'].map(text);
const base = await writeXlsxWorkbook([{ name: 'Presupuesto', headers: ['a'], rows: [['b']] }]);
async function bookOf(rows, { positions = true } = {}) {
  const entries = await readZip(base);
  const cell = (c, x, y) => {
    if (c === null && positions) return '';
    const { inner = '', type } = c === null ? {} : typeof c === 'number' ? { inner: `<v>${c}</v>` } : c;
    return `<c${positions ? ` r="${String.fromCharCode(65 + x)}${y + 1}"` : ''}${type ? ` t="${type}"` : ''}>${inner}</c>`;
  };
  const xml = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, y) => `<row${positions ? ` r="${y + 1}"` : ''}>${r.map((c, x) => cell(c, x, y)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const path = [...entries.keys()].find((name) => /sheet1\.xml$/.test(name));
  entries.set(path, new TextEncoder().encode(xml));
  return writeZip([...entries].map(([name, data]) => ({ path: name, name, data, bytes: data, content: data })));
}
async function importOf(rows, options) {
  const sheet = await sheets.readSpreadsheetSource(await bookOf([HEAD, [text('01'), null, text('Uno')], ...rows], options), 'a.xlsx');
  const { headerRow, mapping } = sheets.detectHeaderAndMapping(sheet);
  return sheets.buildBudgetFromSpreadsheet(sheet, { headerRow, mapping, decimalMode: 'auto', title: 't', currency: 'EUR', rates: sheets.defaultImportRates() });
}
const item = (code, { body = null, quantity = 10, price = 5, amount = null, guid = null } = {}) => [text(code), text('m2'), text('Muro'), body, quantity, price, amount, guid];
const kinds = (preview) => preview.warnings.map((w) => w.kind);

await test('R2-A03 a formula without its result is said', async () => {
  const pending = { inner: '<f>2+3</f>' };
  const empty = { inner: '<f>2+3</f><v></v>' };
  for (const price of [pending, empty]) {
    const preview = await importOf([item('01.01', { price })]);
    assert.deepEqual(preview.warnings.map((w) => [w.kind, w.detail]), [['noResult', 'F3']]);
  }
  assert.deepEqual(kinds(await importOf([item('01.01', { price: { inner: '<f>2+3</f><v>5</v>' } })])), []);
  assert.deepEqual(kinds(await importOf([item('01.01', { amount: pending })])), [], 'the amount is worked out here');
});

await test('R2-A04 rows and cells without their position are read', async () => {
  const preview = await importOf([item('01.01'), item('01.02', { price: 1.5 })], { positions: false });
  assert.equal(preview.amounts.pem, 65);
  const table = await readXlsxTable(await bookOf([[text('A'), text('B')], [null, 7]], { positions: false }));
  assert.deepEqual(table.rows.map((r) => r.B), ['7']);
});

await test('R2-A05 two long texts of one code are both kept', async () => {
  const both = await importOf([item('01.01', { body: text('Uno largo') }), item('01.01', { body: text('Otro largo') })]);
  assert.deepEqual(Object.values(both.budget.concepts).map((c) => c.text).filter(Boolean), ['Uno largo', 'Otro largo']);
  assert.deepEqual(kinds(both), ['duplicateCodeRenamed']);
  for (const bodies of [[text('Uno largo'), null], [null, text('Uno largo')]]) {
    const one = await importOf(bodies.map((body) => item('01.01', { body })));
    assert.deepEqual([kinds(one), one.budget.concepts['01.01'].text], [[], 'Uno largo']);
  }
});

await test('R2-A14, A15, A17 codes of characters, prices that are rounded and identifiers', async () => {
  const row = item('01.01');
  row[2] = text('Muro_x000D_\nalto _x005F_x000D_');
  const preview = await importOf([row]);
  assert.ok(preview.budget.concepts['01.01'].summary.startsWith('Muro'));
  assert.ok(!preview.budget.concepts['01.01'].summary.startsWith('Muro_x'));
  assert.deepEqual((await importOf([item('01.01', { price: 0.1234 })])).warnings.map((w) => [w.kind, w.actual]), [['roundedPrice', 0.12]]);
  assert.deepEqual(kinds(await importOf([item('01.01', { price: 12.340000000000002 })])), []);
  const guid = '2O2Fr$t4X7Zf8NOew3FLOH';
  const linked = await importOf([item('01.01', { guid: text(`${guid}; no`) })]);
  assert.deepEqual([linked.budget.root.children[0].children[0].lines[0].guids, kinds(linked)], [[guid], ['badGuid']]);
});

console.log(`\nt282: ${passed} passed, ${failed.length} failed`);
if (failed.length > 0) process.exit(1);
