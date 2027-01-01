// Browser E2E check for C4 (Quality Control plan, results & BCF non-conformity integration)
// and Round 4 B2/B3/B4 reports in BudgetReportDialog, Tab focus trap, Escape, 800x600, gl/en locales, zero errors.
// Usage: node budget-quality-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const BC3_PATH = path.join(outDir, 'obra-c4.bc3');
writeFileSync(
  BC3_PATH,
  [
    '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
    '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
    '~C|OBRA##||Edificio C4|0|',
    '~D|OBRA##|C01#\\1\\1\\|',
    '~C|C01#||Estructura|0|',
    '~D|C01#|HOR01\\1\\150\\|',
    '~C|HOR01|m3|Hormigón armado HA-25|140.00|'
  ].join('\r\n'),
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9830 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-quality-${mode}`)
});
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) => {
  errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
});

await cdp.send('Log.enable');
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
    await sleep(100);
  }
  throw new Error('timeout ' + expr);
}
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;
const click = (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent?.trim() ?? null`);
const setFile = async (selector, filePath) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`, 90000);

  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFile(q('bc3-file-input'), BC3_PATH);
  await waitFor(has('quality-open'));

  // C4-1: Open Quality dialog -> Suggest plan -> log result -> mark as fail -> create BCF issue in bcfStore!
  await click(q('quality-open'));
  await waitFor(has('quality-dialog'));
  await click(q('quality-suggest'));
  await waitFor(has('quality-check-qc1'));
  await click(q('quality-log-result'));
  await waitFor(has('quality-result-status-r1'));
  await ev(`(() => {
    const sel = document.querySelector('${q('quality-result-status-r1')}');
    sel.value = 'fail';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(has('quality-create-bcf-r1'));
  await click(q('quality-create-bcf-r1'));
  await waitFor(has('quality-bcf-badge-r1'));
  const openBcfKpi = await text('quality-kpi-bcf');
  const bcfCount = await ev(`(async () => (await import('/src/ui/stores/bcfStore.ts')).bcfStore.getState().project.topics.length)()`);
  check('C4-1-plan-result-bcf', openBcfKpi === '1' && bcfCount >= 1, { openBcfKpi, bcfCount });

  // C4-2: 800x600 viewport, Tab focus trap, gl/en locales, Escape close
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  let outside = 0;
  for (let i = 0; i < 18; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('quality-dialog')}').contains(document.activeElement)`))) outside++;
  }
  const fit = await ev(`(() => {
    const d = document.querySelector('[data-testid="quality-dialog"]');
    const r = d.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflowX: d.scrollWidth > d.clientWidth + 2 };
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('[data-testid="quality-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('[data-testid="quality-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('quality-dialog')}`);
  check(
    'C4-2-800x600-i18n',
    fit.w <= 800 && fit.h <= 600 && !fit.overflowX && outside === 0 && /Control de calidade/i.test(glTitle) && /Quality control/i.test(enTitle),
    { ...fit, outside, glTitle, enTitle }
  );

  // C4-3: Seed B2/B3/B4 records and preview Quality, Purchases and Invoices PDFs in BudgetReportDialog
  await ev(`(async () => {
    const { budgetStore } = await import('/src/ui/stores/budgetStore.ts');
    budgetStore.edit({
      do: 'extras',
      rows: [
        ['suppliers', 's1', { name: 'Proveedor C4', taxId: 'B99', trade: '', contact: '', email: '', phone: '', note: '' }],
        ['contracts', 'c1', { kind: 'contract', number: 'C-01', title: 'Contrato Hormigón', supplier: 's1', date: '2026-12-10', status: 'signed', vat: 21, retention: 5, days: 30, start: '', end: '', note: '', lines: [{ id: 'l1', kind: 'work', ref: 'C01/HOR01', code: 'HOR01', unit: 'm3', summary: 'Hormigón', quantity: 100, price: 120 }] }],
        ['invoices', 'i1', { kind: 'received', number: 'FAC-C4', date: '2026-12-20', due: '2027-01-20', supplier: 's1', customer: '', taxId: '', contract: 'c1', certification: null, deliveries: [], status: 'approved', paid: '', stated: null, vat: 21, retention: 5, note: '', lines: [{ id: 'l1', kind: 'work', ref: 'C01/HOR01', code: 'HOR01', unit: 'm3', summary: 'Hormigón', quantity: 50, price: 120, of: 'l1' }] }]
      ]
    });
    return true;
  })()`);
  await click(q('budget-reports-open'));
  await waitFor(has('budget-report-dialog'));
  const checkKind = async (kind, needle) => {
    await ev(`(() => {
      const sel = document.querySelector('${q('report-kind')}');
      sel.value = ${JSON.stringify(kind)};
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(120);
    return ev(`document.querySelector('[data-testid="report-preview-stage"] svg')?.textContent?.includes(${JSON.stringify(needle)}) ?? false`);
  };
  const hasQ = await checkKind('quality', 'ENS-001');
  const hasP = await checkKind('purchases', 'Contrato');
  const hasI = await checkKind('invoices', 'FAC-C4');
  check('C4-3-report-dialog-c4-b2-b3-b4', hasQ && hasP && hasI && errors.length === 0, { hasQ, hasP, hasI, errors });

  // R4-A01 to A03: a lot that is no number is told; and with many items, any of them can be chosen and the
  // specifications draw only what is seen
  await ev(`document.querySelector('${q('budget-report-dialog')} [data-testid="budget-report-close"], ${q('budget-report-dialog')} button[aria-label]')?.focus(); true`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('budget-report-dialog')}`);
  await ev(`(async () => {
    const { budgetStore } = await import('/src/ui/stores/budgetStore.ts');
    const items = Array.from({ length: 900 }, (_, i) => 'P' + i);
    const of = (from) => items.slice(from, from + 300).map((code) => code + '\\\\1\\\\2\\\\').join('');
    const text = '~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||Muchas|0|~D|R##|A#\\\\1\\\\1\\\\B#\\\\1\\\\1\\\\C#\\\\1\\\\1\\\\|~C|A#||A|0|~C|B#||B|0|~C|C#||C|0|~D|A#|' + of(0) + '|~D|B#|' + of(300) + '|~D|C#|' + of(600) + '|' + items.map((code) => '~C|' + code + '|m2|Partida ' + code + '|3|~T|' + code + '|Texto|').join('');
    await budgetStore.open(new File([text], 'muchas.bc3'));
    return true;
  })()`);
  const write = (id, value) => ev(`(() => { const el = document.querySelector('${q(id)}'); el.value = ${JSON.stringify(value)}; for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true })); return el.value; })()`);
  const stored = (table) => ev(`(async () => Object.values((await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.budget.extras?.['${table}'] ?? {})[0])()`);
  await click(q('quality-open'));
  await click(q('quality-add'));
  await waitFor(has('quality-item'));
  const shownItem = await write('quality-item', 'P899');
  await write('quality-lot-size', '2o');
  await click(q('quality-save-check'));
  const refusedLot = await text('quality-notice');
  await write('quality-lot-size', '20');
  await click(q('quality-save-check'));
  const saved = await stored('quality');
  check('C4-4-lot-and-item', /2o/.test(refusedLot) && saved.lotSize === 20 && saved.itemId === 'C/P899' && shownItem.startsWith('P899'), { refusedLot, lot: saved.lotSize, item: saved.itemId, shownItem });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('quality-dialog')}`);
  // The same field in the other tools that have it, and the numbers of the study of carbon.
  const closed = async (dialog) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await waitFor(`!${has(dialog)}`);
  };
  await click(q('maintenance-open'));
  await click(q('maintenance-add'));
  await waitFor(has('maintenance-item'));
  const unknown = await write('maintenance-item', 'NADA');
  const refusedItem = await ev(`document.querySelector('${q('maintenance-dialog')} [role="status"]')?.textContent ?? ''`);
  await write('maintenance-item', 'P899');
  await click(q('maintenance-save-task'));
  const task = await stored('maintenance');
  check('C4-6-item-of-a-task', unknown === '' && /NADA/.test(refusedItem) && task.itemIds[0] === 'C/P899', { unknown, refusedItem, items: task.itemIds });
  await closed('maintenance-dialog');
  await click(q('plan-measure-open'));
  await waitFor(has('plan-target-item'));
  const target = await write('plan-target-item', 'P899');
  check('C4-7-item-of-a-plan', target.startsWith('P899 (m2)'), { target });
  await closed('plan-measure-dialog');
  await click(q('carbon-open'));
  await waitFor(has('carbon-area'));
  await write('carbon-area', '2oo');
  await click(q('carbon-save-study'));
  const refusedArea = await text('carbon-notice');
  const noStudy = await stored('carbonStudy');
  await write('carbon-area', '200');
  await click(q('carbon-save-study'));
  check('C4-8-area-of-carbon', /2oo/.test(refusedArea) && noStudy === undefined && (await stored('carbonStudy')).areaM2 === 200, { refusedArea, noStudy });
  await closed('carbon-dialog');
  await click(q('specs-open'));
  await waitFor(has('specs-item-P0'));
  await sleep(300);
  const cards = () => ev(`document.querySelectorAll('[data-testid^="specs-item-"]').length`);
  const drawn = await cards();
  await ev(`(() => { const el = document.querySelector('${q('specs-preview')}'); el.scrollTop = el.scrollHeight; return true; })()`);
  await waitFor(has('specs-item-P899'));
  check('C4-5-specifications-of-many-items', drawn > 0 && drawn <= 200 && (await cards()) <= 300 && errors.length === 0, { drawn, errors });
} catch (err) {
  check('C4-fatal', false, { error: String(err), errors });
} finally {
  try { await cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
