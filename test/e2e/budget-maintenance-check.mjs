// Browser E2E check for C6 (Operation & Maintenance Manual linked to 3D elements)
// and Round 5 B5/B6/B7 PDF previews in BudgetReportDialog, Tab focus trap, Escape, 800x600, gl/en locales, zero errors.
// Usage: node budget-maintenance-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const GUID_ROOF = '2O2Fr$t4X7Zf8NOew3FLOH';
const BC3_PATH = path.join(outDir, 'obra-c6.bc3');
writeFileSync(
  BC3_PATH,
  [
    '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
    '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
    '~C|OBRA##||Edificio C6|0|',
    '~D|OBRA##|C01#\\1\\1\\|',
    '~C|C01#||Cubierta|0|',
    '~D|C01#|CUB01\\1\\200\\|',
    '~C|CUB01|m2|Impermeabilización de cubierta plana|45.00|',
    `~M|C01#\\CUB01|1\\1\\|200|\\Cubierta#${GUID_ROOF}\\1\\20\\10\\1\\\\|`
  ].join('\r\n'),
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9890 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-maintenance-${mode}`)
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
  await waitFor(has('maintenance-open'));

  // C6-1: Open Maintenance dialog -> Propose plan -> verify 3D element linked -> edit cost with comma
  await click(q('maintenance-open'));
  await waitFor(has('maintenance-dialog'));
  await click(q('maintenance-suggest'));
  await waitFor(has('maintenance-task-mt1'));
  const elemKpi = await text('maintenance-kpi-elements');
  const hasShow3d = await ev(has('maintenance-show-3d'));
  await ev(`(() => {
    const cost = document.querySelector('${q('maintenance-cost-input')}');
    cost.value = '350,50';
    cost.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await click(q('maintenance-save-task'));
  await sleep(100);
  const horizonKpi = await text('maintenance-kpi-horizon');
  check('C6-1-propose-3d-link-edit', elemKpi === '1' && hasShow3d && Boolean(horizonKpi), { elemKpi, hasShow3d, horizonKpi });

  // C6-2: 800x600 viewport, Tab focus trap, gl/en locales, Escape close
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  let outside = 0;
  for (let i = 0; i < 18; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('maintenance-dialog')}').contains(document.activeElement)`))) outside++;
  }
  const fit = await ev(`(() => {
    const d = document.querySelector('[data-testid="maintenance-dialog"]');
    const r = d.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflowX: d.scrollWidth > d.clientWidth + 2 };
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('[data-testid="maintenance-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('[data-testid="maintenance-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('maintenance-dialog')}`);
  check(
    'C6-2-800x600-i18n-keyboard',
    fit.w <= 800 && fit.h <= 600 && !fit.overflowX && outside === 0 && /Manual de uso e mantemento/i.test(glTitle) && /Operation & maintenance manual/i.test(enTitle),
    { ...fit, outside, glTitle, enTitle }
  );

  // C6-3: Seed B5/B6/B7 data and preview maintenance, results, cashFlow and accounting PDFs
  await ev(`(async () => {
    const { budgetStore } = await import('/src/ui/stores/budgetStore.ts');
    budgetStore.edit({
      do: 'extras',
      rows: [
        ['costs', 'CUB01', 35],
        ['suppliers', 's1', { name: 'Proveedor C6', taxId: 'B99', trade: '', contact: '', email: '', phone: '', note: '' }],
        ['invoices', 'i1', { kind: 'received', number: 'FAC-C6', date: '2026-12-20', due: '2027-01-20', supplier: 's1', customer: '', taxId: '', contract: null, certification: null, deliveries: [], status: 'approved', paid: '', stated: null, vat: 21, retention: 5, note: '', lines: [{ id: 'l1', kind: 'work', ref: 'C01/CUB01', code: 'CUB01', unit: 'm2', summary: 'Cubierta', quantity: 100, price: 36 }] }]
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
    await sleep(140);
    return ev(`document.querySelector('[data-testid="report-preview-stage"] svg')?.textContent?.includes(${JSON.stringify(needle)}) ?? false`);
  };
  const hasM = await checkKind('maintenance', 'MNT-CUB');
  const hasRes = await checkKind('results', 'CUB01');
  const hasCf = await checkKind('cashFlow', '2027-01');
  const hasAcc = await checkKind('accounting', 'FAC-C6');
  check('C6-3-report-dialog-c6-b5-b6-b7', hasM && hasRes && hasCf && hasAcc && errors.length === 0, { hasM, hasRes, hasCf, hasAcc, errors });
} finally {
  try { await cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

const ok = results.length === 3 && results.every((r) => r.ok);
console.log(ok ? 'BUDGET MAINTENANCE CHECK PASSED' : 'BUDGET MAINTENANCE CHECK FAILED');
process.exit(ok ? 0 : 1);
