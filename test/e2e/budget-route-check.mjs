// Browser E2E check of the whole way of a budget: made from the model by rules (or opened from a real BC3), with items of
// a price bank, edited, adjusted, linked to the plan, certified, closed, with a new price, with its forecast, printed, in
// Excel, saved and opened again. At each step the money of the viewer is the money that is worked out again from nothing.
// Usage: node budget-route-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../../scripts/lib/ts-resolve.mjs';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

registerTsResolve();
const { readBudget } = await import('../../src/domain/cost/readBudget.ts');
const { readXlsxRowsByColumnLetters } = await import('../../src/domain/spreadsheet/xlsxReader.ts');

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const TEST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(TEST, 'fixtures/generated');
const REAL = path.join(TEST, 'models/bc3');
const PLAN = readFileSync(path.join(FIXTURES, 'building-5d.plan.json'), 'utf8');
const DOWNLOADS = path.resolve(outDir, `route-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const rule = (id, ifcClass, chapterCode, chapterName, itemCode, unit, summary, price, measure, factor) =>
  ({ id, enabled: true, filter: { ifcClass }, chapterCode, chapterName, itemCode, unit, summary, price, measure, ...(factor ? { factor } : {}) });
const RULES = path.resolve(outDir, `route-${mode}-rules.json`);
writeFileSync(RULES, JSON.stringify({ version: 1, name: 'Obra de reglas', rules: [
  rule('a', 'IfcFooting', '01', 'Cimentación', '01.01', 'm3', 'Hormigón en zapatas', 86.88, 'volume'),
  rule('b', 'IfcColumn', '02', 'Estructura', '02.01', 'm3', 'Pilares', 310.25, 'volume'),
  rule('c', 'IfcSlab', '02', 'Estructura', '02.02', 'm2', 'Forjados', 64.9, 'area'),
  rule('d', 'IfcWall', '03', 'Albañilería', '03.01', 'm2', 'Fábrica', 38.75, 'area'),
  rule('e', 'IfcWall', '03', 'Albañilería', '03.02', 'm2', 'Enlucido, dos caras', 12.45, 'area', 2)
] }));

let failed = 0;
const check = (id, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9640 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-route-${mode}`) });
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
cdp.on('Runtime.consoleAPICalled', (p) => p.type === 'error' && errors.push(p.args.map((a) => a.value ?? a.description).join(' ')));
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS });
await applyMode(cdp.send, mode);

const ev = cdp.evaluate;
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;
const waitFor = async (expr, timeout = 30000) => {
  for (const t0 = Date.now(); Date.now() - t0 < timeout; await sleep(100)) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
  }
  throw new Error(`timeout ${expr}`);
};
const click = async (id) => (await waitFor(has(id)), ev(`document.querySelector('${q(id)}').click(); true`));
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`);
const put = (id, value, name = 'change') =>
  ev(`(() => { const el = document.querySelector('${q(id)}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('${name}', { bubbles: true })); return true; })()`);
const setFile = async (selector, file) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
};
/** The budget store, with the modules that work out money. */
const inApp = (body) => ev(`(async () => {
  const [{ budgetStore }, amounts, { certifiedPem }, { leavesOf }] = await Promise.all(['/src/ui/stores/budgetStore.ts', '/src/domain/cost/amounts.ts', '/src/domain/cost/certification.ts', '/src/domain/cost/costLinks.ts'].map((m) => import(m)));
  const s = budgetStore.getState();
  ${body}
})()`);
/** Pem, total and what each certification comes to; null when the money kept is not the one worked out from nothing. */
const money = () => inApp(`
  const { budget, amounts: kept } = s.read;
  const again = amounts.budgetAmounts(budget, kept.basis);
  const wrong = [...again.items].filter(([id, a]) => kept.items.get(id)?.amount !== a.amount || kept.items.get(id)?.price !== a.price);
  if (wrong.length || kept.items.size !== again.items.size || again.pem !== kept.pem || again.total !== kept.total) return { wrong: wrong.slice(0, 3), pem: [kept.pem, again.pem] };
  return { pem: kept.pem, total: kept.total, items: kept.items.size, certified: s.certifications.map((c) => certifiedPem(budget, kept, c)) };`);
const edit = (change) => inApp(`return budgetStore.edit(${JSON.stringify(change)});`);
const good = (m) => typeof m.total === 'number';
const plain = (value, digits = 2) => new Intl.NumberFormat('es-ES', { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: 'always' }).format(value);
const download = async (ext) => {
  for (let i = 0; i < 300; i++, await sleep(100)) {
    const name = readdirSync(DOWNLOADS).find((f) => f.endsWith(ext));
    if (!name) continue;
    await sleep(200);
    const bytes = readFileSync(path.join(DOWNLOADS, name));
    rmSync(path.join(DOWNLOADS, name));
    return new Uint8Array(bytes);
  }
  throw new Error(`no ${ext}`);
};
/** What a PDF writes. It is not compressed, and the texts are WinAnsi. */
const wordsOf = (pdf) => [...new TextDecoder('windows-1252').decode(pdf).matchAll(/\(((?:\\.|[^\\)])*)\) ?Tj/g)].map((m) => m[1].replace(/\\(\d{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8))).replace(/\\(.)/g, '$1')).join('\n').replace(/[\u00a0\u202f]/g, ' ');

async function route(name, { bank, start, plan }) {
  const at = {};
  const step = async (label) => {
    at[label] = await money();
    if (!good(at[label])) check(`${name} ${label}: the money kept is the money worked out again`, false, at[label]);
    return at[label];
  };
  await start();
  const first = await step('start');

  // An item of a bank, with the price that it says.
  await click('price-banks-open');
  await waitFor(has('price-banks-dialog'));
  await setFile(q('price-bank-file-input'), bank);
  await waitFor(`${has('bank-tree')} && document.querySelector('${q('bank-tree')}').children.length > 0`);
  const wanted = await inApp(`
    const { priceBankStore } = await import('/src/ui/stores/priceBankStore.ts');
    const { conceptPriceInfo } = await import('/src/domain/cost/priceBank.ts');
    const b = priceBankStore.getState(); const { read } = b.banks.find((x) => x.id === b.activeId);
    // Rather one that the budget has not; if it has them all, the one of the bank comes with another code.
    const priced = leavesOf(read.budget.root).filter((i) => !/[%&]/.test(i.code) && !read.amounts.percentItems.has(i.id) && read.budget.concepts[i.concept]?.breakdown.length > 0 && conceptPriceInfo(read.budget, read.amounts, i.concept).hasPrice);
    const item = priced.find((i) => !s.read.budget.concepts[i.concept]) ?? priced[0];
    return { code: item.code };`);
  await put('bank-search', wanted.code, 'input');
  await waitFor(has(`bank-row-${wanted.code}`));
  await click(`bank-row-${wanted.code}`);
  await click('bank-copy-btn');
  await sleep(200);
  if (await ev(has('bank-conflict-dialog'))) {
    await click('bank-conflict-all-rename');
    await click('bank-conflict-apply');
  }
  await waitFor(has('bank-notice'));
  await click('price-bank-tab-compare');
  await waitFor(has('bank-compare-view'));
  const same = await ev(`document.querySelector('${q('bank-compare-view')}').textContent`);
  await click('price-banks-close');
  const banked = await step('bank');
  const copied = await inApp(`return leavesOf(s.read.budget.root).filter((i) => i.code.startsWith(${JSON.stringify(wanted.code)})).map((i) => s.read.amounts.items.get(i.id).amount)[0];`);
  check(`${name} 1 an item of the bank is copied, and is worth its price`, banked.items === first.items + 1 && copied > 0 && banked.pem > first.pem, { wanted, copied, before: first.pem, after: banked.pem, same: same.slice(0, 90) });

  // Edited: a price, a quantity, a code and a deletion, and all the way back and forth.
  const ids = await inApp(`return leavesOf(s.read.budget.root).filter((i) => !s.read.amounts.percentItems.has(i.id) && i.lines.length === 0 && s.read.amounts.items.get(i.id).amount > 0 || i.lines.length > 0 && s.read.amounts.items.get(i.id).amount > 0).slice(0, 4).map((i) => [i.id, i.concept, s.read.amounts.items.get(i.id).price]);`);
  const refused = [await edit({ do: 'price', id: ids[0][0], price: Math.round(ids[0][2] * 125) / 100 }), await edit({ do: 'code', key: ids[1][1], code: 'RUTA.1' }), await edit({ do: 'general', rates: { indirect: 3, overhead: 13, profit: 6, vat: 21 } })];
  const edited = await step('edit');
  await inApp('for (let i = 0; i < 3; i++) budgetStore.undoEdit(); return 1;');
  const undone = await step('undo');
  await inApp('for (let i = 0; i < 3; i++) budgetStore.redoEdit(); return 1;');
  const redone = await step('redo');
  check(`${name} 2 edited, undone and done again`, refused.every((r) => r === null) && edited.pem !== banked.pem && undone.pem === banked.pem && undone.total === banked.total && redone.total === edited.total, { refused, banked: banked.pem, edited: edited.pem });

  // Adjusted to a round amount.
  const target = Math.round(edited.pem * 0.97);
  await click('budget-view-items');
  if (!(await ev(has('budget-adjust')))) await click('budget-edit');
  await click('budget-adjust');
  await waitFor(has('budget-adjust-dialog'));
  await cdp.send('Input.insertText', { text: String(target) });
  await click('budget-adjust-calculate');
  await waitFor(has('budget-adjust-result'), 60000);
  const said = await text('budget-adjust-reached');
  await click('budget-adjust-apply');
  await waitFor(`!${has('budget-adjust-dialog')}`);
  const adjusted = await step('adjust');
  check(`${name} 3 adjusted to what was said`, said.replace(/[\s\u00a0\u202f]/g, ' ').includes(plain(adjusted.pem)) && Math.abs(adjusted.pem - target) / target < 0.002, { target, said, pem: adjusted.pem });

  // The bar of the plan gives its place to the tools while editing.
  await click('budget-edit');
  // The plan has the money of the budget, or says what is left.
  await ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts'); const { parseScheduleJson } = await import('/src/domain/schedule4d/exchange.ts'); s.setSchedule(parseScheduleJson(${JSON.stringify(PLAN)})); return true; })()`);
  if (plan) {
    await waitFor(`document.querySelector('${q('budget-autolink')}')?.disabled === false`);
    await click('budget-autolink');
    await waitFor(has('budget-link-report'));
  }
  const number = (t) => Number(t.replace(/[^\d,-]/g, '').replace(',', '.'));
  const [linked, unlinked] = [number((await text('budget-linked')) ?? '0'), number((await text('budget-unlinked')) ?? '0')];
  check(`${name} 4 what is in the plan and what is not add up to the budget`, Math.abs(linked + unlinked - adjusted.pem) < 0.011 && (!plan || linked > 0), { linked, unlinked, pem: adjusted.pem });

  // Certified, closed, and then changed.
  await click('budget-view-certify');
  await click('cert-add');
  await waitFor(has('cert-close-btn'));
  await inApp(`
    const at = {};
    for (const i of leavesOf(s.read.budget.root).slice(0, 5)) if (!s.read.amounts.percentItems.has(i.id)) at[i.id] = i.quantity / 2;
    const c = s.certifications[0];
    return budgetStore.putCertification({ ...c, quantities: at }, c.number);`);
  const open = await step('certify');
  await click('cert-close-btn');
  await waitFor(has('cert-closed-badge'));
  const closed = await step('close');
  check(`${name} 5 closing a certification leaves it as it was`, closed.certified.length === 1 && open.certified[0] > 0 && closed.certified[0] === open.certified[0] && closed.pem === open.pem, { open: open.certified, closed: closed.certified });

  await click('cert-add');
  await waitFor(has('cert-new-price-btn'));
  await click('cert-new-price-btn');
  await waitFor(has('new-price-dialog'));
  await put('new-price-summary', 'Precio de la ruta', 'input');
  await put('new-price-qty', '3', 'input');
  await put('new-price-price', '123,45', 'input');
  await click('new-price-submit');
  await waitFor(`!${has('new-price-dialog')}`);
  await edit({ do: 'price', id: (await inApp(`return leavesOf(s.read.budget.root)[0].id;`)), price: 999 });
  const priced = await step('new price');
  const added = await inApp(`const i = leavesOf(s.read.budget.root).find((x) => s.read.budget.concepts[x.concept].summary === 'Precio de la ruta'); return s.read.amounts.items.get(i.id);`);
  check(`${name} 6 a new price costs what was typed, and the closed one does not move`, added.price === 123.45 && priced.certified[0] === closed.certified[0], { added, certified: priced.certified });

  await click('cert-sub-forecast');
  await waitFor(has('forecast-view'));
  const forecast = await text('forecast-final-pem');
  check(`${name} 7 the forecast is the budget, with nothing else known`, forecast.replace(/[\s\u00a0\u202f]/g, ' ').includes(plain(priced.pem)), { forecast, pem: priced.pem });
  await click('cert-sub-cert');

  // On paper and in Excel.
  await click('budget-view-items');
  await click('budget-reports-open');
  await waitFor(has('budget-report-dialog'));
  await put('report-kind', 'budget');
  await waitFor(`!!document.querySelector('${q('report-preview-stage')} svg')`);
  await click('report-export-pdf');
  const paper = wordsOf(await download('.pdf'));
  await click('report-export-excel');
  const book = await download('.xlsx');
  await ev(`document.querySelector('${q('budget-report-dialog')}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await waitFor(`!${has('budget-report-dialog')}`).catch(() => cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', windowsVirtualKeyCode: 27 }));
  const cells = (await readXlsxRowsByColumnLetters(book, { sheetName: 'Resumen', startRow: 1 })).rows.flatMap((r) => Object.values(r.cells ?? r)).map((v) => Number(typeof v === 'object' && v ? v.value : v));
  const inBook = [priced.pem, priced.total].map((v) => cells.some((c) => Math.abs(c - v) < 0.005));
  check(`${name} 8 the paper and Excel have the same total`, paper.includes(plain(priced.pem)) && inBook.every(Boolean), { onPaper: paper.includes(plain(priced.pem)), inBook, pem: priced.pem, total: priced.total });

  // To a file, and back from it; and the session after a reload.
  await click('budget-save');
  const bytes = await download('.bc3');
  const back = readBudget(bytes).value;
  check(`${name} 9 the saved file, opened again, has the same money`, back.amounts.pem === priced.pem && back.amounts.total === priced.total && back.amounts.items.size === priced.items, { back: [back.amounts.pem, back.amounts.total, back.amounts.items.size], pem: priced.pem });
  await sleep(1500);
  await ev('window.__old = 1; true');
  await cdp.send('Page.reload');
  await waitFor(`!window.__old && !!window.__gubim_dev__ && ${'!!document.querySelector(\'.tab-s4d\')'}`);
  await waitFor(`(async () => !!(await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read)()`);
  const later = await step('reload');
  const isClosed = await inApp('return s.certifications.map((c) => !!c.closed).join();');
  check(`${name} 10 after a reload it is all there`, later.pem === priced.pem && later.total === priced.total && String(later.certified) === String(priced.certified) && isClosed === 'true,false', { later: [later.pem, later.certified], priced: [priced.pem, priced.certified], isClosed });
}

const openPanel = async () => {
  await ev(`document.querySelector('.tab-s4d').click(); true`);
  await sleep(100);
  if (!(await ev(has('budget-panel')))) await click('s4d-open-budget');
  await waitFor(has('budget-panel'));
};
/** As the first time. */
const clean = async () => {
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await cdp.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'all' });
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
};

try {
  await clean();
  await route('building-5d', {
    bank: existsSync(REAL) ? path.join(REAL, 'planta.bc3') : path.join(FIXTURES, 'building-5d.bc3'),
    plan: true,
    start: async () => {
      await setFile('input[type=file][accept=".ifc"]', path.join(FIXTURES, 'building-5d.ifc'));
      await waitFor(`document.body.textContent.includes('building-5d.ifc')`, 40000);
      await ev(`document.querySelector('.tab-qto').click(); true`);
      await click('qto-rules-btn');
      await waitFor(has('budget-rules-dialog'));
      await setFile(q('rules-json-input'), RULES);
      await waitFor(`document.querySelectorAll('${q('rule-stats')}').length === 5 && !document.querySelector('${q('rules-create-budget')}').disabled`, 40000);
      await click('rules-create-budget');
      await waitFor(`!${has('budget-rules-dialog')}`);
      await waitFor(`(async () => !!(await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read)()`);
      await openPanel();
    }
  });
  // The real ones are not in every copy of the repository.
  for (const name of ['guadix', 'vua1', 'corsam']) {
    const file = path.join(REAL, `${name}.bc3`);
    if (!existsSync(file)) continue;
    await clean();
    await route(name, {
      bank: path.join(FIXTURES, 'building-5d.bc3'),
      plan: false,
      start: async () => {
        await openPanel();
        await setFile(q('bc3-file-input'), file);
        await waitFor(has('budget-totals'));
      }
    });
  }
  check('RT no errors', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `route-${mode}-failed.png`), Buffer.from(data, 'base64'));
  check('HARNESS', false, { error: String(err), errors: errors.slice(0, 5) });
} finally {
  cdp.close();
  proc.kill();
}
process.exit(failed === 0 ? 0 : 1);
