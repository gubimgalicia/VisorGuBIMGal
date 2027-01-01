// What the review of round 2 found with A2 (offers) and A7 (attachments) joined to A8, A11 and B1.
// Run: node --experimental-strip-types test/t267-round-two-review-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { clipOf } = await import('../src/domain/cost/editBudget.ts');
const { exportBudgetExcel } = await import('../src/domain/cost/budgetExcel.ts');
const { listWorkbookSheets } = await import('../src/domain/spreadsheet/xlsxReader.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { parseBc3Attachments } = await import('../src/domain/cost/bc3Attachments.ts');
const A = await import('../src/domain/cost/itemAttachments.ts');
const O = await import('../src/domain/cost/contractorOffers.ts');

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n${error.message}`);
  }
}

const enc = (text) => new TextEncoder().encode(text);
const HEAD = '~V|Test|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const work = (code, price, title = 'Obra') =>
  enc(`${HEAD}~C|OBRA##||${title}|0|~C|C01#||Capítulo|0|~C|${code}|m3|Hormigón|${price}|~D|OBRA##|C01#\\1\\1\\|~D|C01#|${code}\\1\\10\\|`);
const opened = async (bytes) => {
  const store = createBudgetStore(async (b, cs) => readBudget(b, cs));
  await store.open(new File([bytes], 'a.bc3'));
  return store;
};
const budgetOf = (store) => store.getState().read.budget;
const attach = (store, key, name, text) => {
  const added = A.addAttachmentRows(budgetOf(store), key, { name, blob: new Blob([text]) });
  assert.equal(store.edit({ do: 'extras', rows: added.rows }), null);
};
const contentOf = async (store, key) =>
  Promise.all(A.attachmentsOf(budgetOf(store), key).map(async (a) => (await A.attachmentFileOf(budgetOf(store), a.fileKey)?.data.text()) ?? null));

await test('~F: several documents in one field, linked files, descriptions with a dot and the address of the record', () => {
  const refs = parseBc3Attachments(
    ['F|P01|1\\ficha.pdf;anexo.pdf\\Ficha v1.2 del fabricante\\13\\foto.png\\\\|docs|', 'G|P01|a.jpg\\b.dxf\\|img/|'],
    'https://example.org/obra/'
  ).get('P01');
  assert.deepEqual(refs.map((r) => [r.recordTag, r.fileName, r.typeCode, r.description, r.kind, r.url]), [
    ['F', 'ficha.pdf', '1', 'Ficha v1.2 del fabricante', 'document', 'https://example.org/obra/docs/ficha.pdf'],
    ['F', 'anexo.pdf', '1', 'Ficha v1.2 del fabricante', 'document', 'https://example.org/obra/docs/anexo.pdf'],
    ['F', 'foto.png', '13', undefined, 'image', 'https://example.org/obra/docs/foto.png'],
    ['G', 'a.jpg', undefined, undefined, 'image', 'https://example.org/obra/img/a.jpg'],
    ['G', 'b.dxf', undefined, undefined, 'drawing', 'https://example.org/obra/img/b.dxf']
  ]);
});

await test('an address inside a BC3 that is not http(s) is never a link', () => {
  const [ref] = parseBc3Attachments(['G|P01|a.jpg\\|javascript:alert(1)|'], '').get('P01');
  assert.equal(ref.url, undefined);
});

await test('an item copied to another budget brings its files, and never shows those of the other one', async () => {
  const from = await opened(work('P01', 100));
  attach(from, 'P01', 'nuestra.txt', 'from');
  const clip = clipOf(budgetOf(from), ['C01/P01']);

  const empty = await opened(work('X01', 5));
  assert.equal(empty.edit({ do: 'insert', parent: 'C01', at: 1, clip }), null);
  assert.deepEqual(await contentOf(empty, 'P01'), ['from']);

  const busy = await opened(work('X01', 5));
  attach(busy, 'X01', 'suya.txt', 'theirs');
  assert.equal(busy.edit({ do: 'insert', parent: 'C01', at: 1, clip }), null);
  assert.deepEqual(await contentOf(busy, 'P01'), ['from']);
  assert.deepEqual(await contentOf(busy, 'X01'), ['theirs']);
  busy.undoEdit();
  assert.deepEqual(Object.keys(budgetOf(busy).extras.files), ['f-1']);
  assert.deepEqual(await contentOf(busy, 'X01'), ['theirs']);
});

await test('a copy inside the same budget shares its file, and a file is not kept twice', async () => {
  const store = await opened(work('P01', 100));
  attach(store, 'P01', 'a.txt', 'one');
  assert.equal(store.edit({ do: 'duplicate', ids: ['C01/P01'] }), null);
  const copy = budgetOf(store).root.children[0].children[1];
  assert.deepEqual(await contentOf(store, copy.concept), ['one']);
  assert.equal(Object.keys(budgetOf(store).extras.files).length, 1);
});

await test('the spreadsheet has the costs and the margins only when they are asked for', async () => {
  const store = await opened(work('P01', 100));
  store.edit({ do: 'extras', rows: [['costs', 'P01', 60]] });
  const { budget, amounts } = store.getState().read;
  const names = async (options) => (await listWorkbookSheets(await exportBudgetExcel(budget, amounts, { locale: 'es', ...options }))).sheetNames;
  assert.ok(!(await names({})).includes('Costes y márgenes'), 'the client would see what the builder earns');
  assert.ok((await names({ includeCosts: true })).includes('Costes y márgenes'));
});

await test('prices of an offer and its choice are one step to undo', async () => {
  const store = await opened(work('P01', 100));
  const blob = new Blob([work('P01', 80)]);
  store.edit({ do: 'extras', rows: O.addOfferRows(budgetOf(store), { name: 'Uno', fileName: 'uno.bc3', date: '2026-12-31', bc3: blob }).rows });
  const [{ id, offer }] = O.offersOf(budgetOf(store));
  const before = budgetOf(store);
  const loaded = { id, offer, read: readBudget(new Uint8Array(await blob.arrayBuffer())).value };
  for (const mode of ['sale', 'cost']) {
    const plan = O.planApplyOffer(store.getState().read, loaded, mode);
    assert.equal(store.edit(O.applyOfferChange(budgetOf(store), id, plan)), null);
    assert.equal(O.offersOf(budgetOf(store))[0].offer.selected, true);
    store.undoEdit();
    assert.equal(O.offersOf(budgetOf(store))[0].offer.selected, undefined);
    assert.deepEqual(budgetOf(store).concepts, before.concepts);
    assert.equal(budgetOf(store).extras.costs, undefined);
  }
});

await test('an extra item that an offer has twice in a chapter keeps both amounts in the table', () => {
  const body = (price, extra) =>
    readBudget(enc(`${HEAD}~C|OBRA##||Obra|0|~C|C01#||Capítulo|0|~C|C01.1#||Uno|0|~C|C01.2#||Dos|0|~C|P01|m3|Hormigón|${price}|~C|N01|ud|Extra|7|~D|OBRA##|C01#\\1\\1\\|~D|C01#|C01.1#\\1\\1\\C01.2#\\1\\1\\|~D|C01.1#|P01\\1\\10\\${extra ? 'N01\\1\\1\\' : ''}|~D|C01.2#|P01\\1\\5\\${extra ? 'N01\\1\\3\\' : ''}|`)).value;
  const offer = (id) => ({ id, offer: { name: id, fileName: '', date: '', bc3: new Blob([]) }, read: body(90, true) });
  const { items, offers } = O.compareOffers(body(100, false), [offer('a'), offer('b')]);
  const added = items.filter((i) => i.addedByContractor);
  assert.deepEqual(added.map((i) => [i.cells.a.amount, i.cells.b.amount]), [[7, 7], [21, 21]]);
  assert.equal(new Set(items.map((i) => i.key)).size, items.length);
  assert.equal(items.reduce((sum, i) => sum + i.cells.a.amount, 0), offers[0].pem.other);
});

await test('the prices of an offer change only the price in use of those of a concept', async () => {
  const store = await opened(work('P01', '100\\120'));
  const read = readBudget(work('P01', 80)).value;
  const plan = O.planApplyOffer(store.getState().read, { id: 'a', offer: { name: 'a' }, read }, 'sale');
  assert.equal(store.edit(plan.change), null);
  assert.deepEqual(budgetOf(store).concepts.P01.prices, [80, 120]);
});

await test('a photo that says that it is turned is not put in a report as it lies', () => {
  const turned = (n) => [0xff, 0xe1, 0, 34, ...enc('Exif\0\0'), ...enc('II'), 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, n, 0, 0, 0, 0, 0, 0, 0];
  const jpeg = (app) => Uint8Array.from([0xff, 0xd8, ...app, 0xff, 0xc0, 0, 17, 8, 0, 10, 0, 20, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  assert.equal(A.jpegBytesToReportImage(jpeg([])).widthPx, 20);
  assert.equal(A.jpegBytesToReportImage(jpeg(turned(1))).widthPx, 20);
  assert.equal(A.jpegBytesToReportImage(jpeg(turned(6))), null);
});

if (failed > 0) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log('t267: all passed');
